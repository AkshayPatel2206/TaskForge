
import "dotenv/config";
import logger from "../lib/logger.js";
import prisma from "../lib/prisma.js";
import { deadLetterQueue, jobQueue } from "../lib/queue.js";
import { Redis } from "ioredis";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const POLL_INTERVAL = 5000;
const MAX_OUTBOX_RETRIES = 5;
const STALE_JOB_TIMEOUT_MS = 60_000;

// Outbox publisher heartbeat
const heartbeatRedis = new Redis({
    host: process.env.REDIS_HOST || "localhost",
    port: Number(process.env.REDIS_PORT || 6379),
});

heartbeatRedis.on("error", (error) => {
    logger.error(
        { err: error },
        "Outbox heartbeat Redis error"
    );
});

const HEARTBEAT_INTERVAL = 10_000;
const HEARTBEAT_TTL = 30;

async function updatePublisherHeartbeat() {
    try {
        await heartbeatRedis.set(
            "taskforge:health:outbox-publisher",
            new Date().toISOString(),
            "EX",
            HEARTBEAT_TTL
        );
    } catch (error) {
        logger.error(
            { err: error },
            "Failed to update outbox publisher heartbeat"
        );
    }
}

// Send first heartbeat immediately
void updatePublisherHeartbeat();

// Refresh heartbeat every 10 seconds
const heartbeatTimer = setInterval(() => {
    void updatePublisherHeartbeat();
}, HEARTBEAT_INTERVAL);

let isRunning = true;

logger.info("Outbox publisher file is executing...");

// Recover stale outbox events
export async function recoverStaleEvents() {
    const staleTime = new Date(Date.now() - 60 * 1000);

    const failedStale = await prisma.outboxEvent.updateMany({
        where: {
            status: "PROCESSING",
            claimedAt: {
                lt: staleTime,
            },
            retryCount: {
                gte: MAX_OUTBOX_RETRIES - 1,
            },
        },
        data: {
            status: "FAILED",
            claimedAt: null,
            retryCount: {
                increment: 1,
            },
            lastError: "Publisher timed out and exceeded max retries.",
        },
    });

    if (failedStale.count > 0) {
        logger.error(
            { failedCount: failedStale.count },
            "Marked stale outbox events as FAILED after max retries"
        );
    }

    const result = await prisma.outboxEvent.updateMany({
        where: {
            status: "PROCESSING",
            claimedAt: {
                lt: staleTime,
            },
            retryCount: {
                lt: MAX_OUTBOX_RETRIES - 1,
            },
        },
        data: {
            status: "PENDING",
            claimedAt: null,
            retryCount: {
                increment: 1,
            },
            lastError: "Publisher timed out. Event moved back to PENDING.",
        },
    });

    if (result.count > 0) {
        logger.warn(
            { recoveredCount: result.count },
            "Recovered stale outbox events"
        );
    }
}

export async function recoverStuckJobs() {
    const cutoff = new Date(
        Date.now() - STALE_JOB_TIMEOUT_MS
    );

    const staleJobs = await prisma.job.findMany({
        where: {
            status: "RUNNING",
            updatedAt: {
                lt: cutoff,
            },
        },
        select: {
            id: true,
        },
    });

    let recoveredCount = 0;

    for (const job of staleJobs) {
        const recovered = await prisma.$transaction(async (tx) => {
            const currentJob = await tx.job.findUnique({
                where: { id: job.id },
                select: { recoveryCount: true },
            });

            if (!currentJob) return false;

            // Maximum crash recoveries allowed
            const MAX_JOB_RECOVERIES = 3;

            if (currentJob.recoveryCount >= MAX_JOB_RECOVERIES) {
                const update = await tx.job.updateMany({
                    where: {
                        id: job.id,
                        status: "RUNNING",
                        updatedAt: { lt: cutoff },
                        recoveryCount: { gte: MAX_JOB_RECOVERIES },
                    },
                    data: {
                        status: "FAILED",

                    },
                });

                if (update.count === 0) return false;

                await tx.jobAttempt.updateMany({
                    where: {
                        jobId: job.id,
                        status: "RUNNING",
                    },
                    data: {
                        status: "FAILED",
                        errorMessage: "Job exceeded maximum crash recoveries.",
                        finishedAt: new Date(),
                    },
                });



                const latestAttempt = await tx.jobAttempt.findFirst({
                    where: { jobId: job.id },
                    orderBy: { attemptNumber: "desc" },
                    select: { attemptNumber: true },
                });

                return {
                    outcome: "FAILED" as const,
                    attemptNumber: latestAttempt?.attemptNumber ?? 0,
                };
            }

            const update = await tx.job.updateMany({
                where: {
                    id: job.id,
                    status: "RUNNING",
                    updatedAt: { lt: cutoff },
                    recoveryCount: currentJob.recoveryCount,
                },
                data: {
                    status: "PENDING",
                    recoveryCount: { increment: 1 },
                },
            });

            if (update.count === 0) return false;

            await tx.jobAttempt.updateMany({
                where: {
                    jobId: job.id,
                    status: "RUNNING",
                },
                data: {
                    status: "FAILED",
                    errorMessage: "Job recovered after worker timeout.",
                    finishedAt: new Date(),
                },
            });

            await tx.outboxEvent.create({
                data: {
                    eventType: "JOB_RETRIED",
                    payload: { jobId: job.id },
                },
            });

            return "RECOVERED";
        });

        if (recovered === "RECOVERED") {
            recoveredCount++;

            logger.warn(
                { jobId: job.id },
                "Stuck job recovered and queued for retry"
            );
        } else if (
            typeof recovered === "object" &&
            recovered !== null &&
            recovered.outcome === "FAILED"
        ) {
            const failureReason =
                "Job exceeded maximum crash recoveries.";

            try {
                await deadLetterQueue.add(
                    "dead-letter-job",
                    {
                        jobId: job.id,
                        errorMessage: failureReason,
                        failedAt: new Date().toISOString(),
                        attemptsMade: recovered.attemptNumber,
                    },
                    {
                        jobId: `${job.id}-dead-letter-${recovered.attemptNumber}`,
                    }
                );

                await prisma.job.update({
                    where: { id: job.id },
                    data: {
                        deadLetteredAt: new Date(),
                        deadLetterError: null,
                    },
                });

                logger.warn(
                    { jobId: job.id },
                    "Stuck job sent to dead-letter queue"
                );
            } catch (error) {
                const errorMessage =
                    error instanceof Error
                        ? error.message
                        : "Unknown DLQ delivery error";

                await prisma.job.update({
                    where: { id: job.id },
                    data: {
                        deadLetterError: errorMessage,
                    },
                });

                logger.error(
                    { jobId: job.id, err: error },
                    "Failed to send stuck job to dead-letter queue"
                );
            }
        }

    }

    return recoveredCount;
}

// Publish pending outbox events to BullMQ
export async function publishPendingEvents() {
    const events = await prisma.outboxEvent.findMany({
        where: {
            status: "PENDING",
        },
        orderBy: {
            createdAt: "asc",
        },
        take: 10,
    });

    for (const event of events) {
        const payload = event.payload as {
            jobId?: string;
            correlationId?: string;
        };

        const jobId = payload.jobId;
        const correlationId = payload.correlationId;

        const logContext = {
            eventId: event.id,
            jobId,
            correlationId,
        };

        try {
            // Claim event atomically
            const claim = await prisma.outboxEvent.updateMany({
                where: {
                    id: event.id,
                    status: "PENDING",
                },
                data: {
                    status: "PROCESSING",
                    claimedAt: new Date(),
                },
            });

            if (claim.count === 0) {
                logger.warn(
                    logContext,
                    "Outbox event already claimed"
                );
                continue;
            }

            if (!jobId) {
                throw new Error("Outbox event does not contain jobId.");
            }

            const job = await prisma.job.findUnique({
                where: { id: jobId },
                select: { priority: true, scheduledAt: true, status: true },
            });

            if (!job || job.status === "CANCELLED") {
                logger.warn(
                    { ...logContext, reason: !job ? "job_not_found" : "job_cancelled" },
                    !job
                        ? "Skipping outbox event because job was deleted"
                        : "Skipping outbox event because job was cancelled"
                );

                await prisma.outboxEvent.update({
                    where: { id: event.id },
                    data: {
                        status: "SKIPPED",
                        claimedAt: null,
                        lastError: null,
                    },
                });
                continue;
            }

            const priorityMap = {
                HIGH: 1,
                NORMAL: 5,
                LOW: 10,
            };

            const queuePriority = priorityMap[job.priority];

            const delay = job.scheduledAt
                ? Math.max(0, job.scheduledAt.getTime() - Date.now())
                : 0;

            const queueJobId =
                event.eventType === "JOB_RETRIED"
                    ? `${jobId}-retry-${event.id}`
                    : jobId;

            // Add job to Redis / BullMQ
            await jobQueue.add(
                "process-job",
                { jobId, correlationId },
                {
                    jobId: queueJobId,
                    priority: queuePriority,
                    delay,
                    attempts: 3,
                    backoff: {
                        type: "exponential",
                        delay: 1000,
                    },
                }
            );

            // Mark event as published
            await prisma.outboxEvent.update({
                where: {
                    id: event.id,
                },
                data: {
                    status: "PUBLISHED",
                    publishedAt: new Date(),
                    claimedAt: null,
                    lastError: null,
                },
            });

            logger.info(
                logContext,
                "Outbox event published successfully"
            );

        } catch (error) {
            const errorMessage =
                error instanceof Error
                    ? error.message
                    : "Unknown publishing error";

            const nextRetryCount = event.retryCount + 1;
            const exceededMaxRetries = nextRetryCount >= MAX_OUTBOX_RETRIES;

            logger.error(
                {
                    ...logContext,
                    err: error,
                    retryCount: nextRetryCount,
                    maxRetries: MAX_OUTBOX_RETRIES,
                },
                exceededMaxRetries
                    ? "Outbox event exceeded max retries and was marked FAILED"
                    : "Failed to publish outbox event"
            );

            // Retry until MAX_OUTBOX_RETRIES, then mark FAILED
            await prisma.outboxEvent.update({
                where: {
                    id: event.id,
                },
                data: {
                    status: exceededMaxRetries ? "FAILED" : "PENDING",
                    claimedAt: null,
                    retryCount: {
                        increment: 1,
                    },
                    lastError: errorMessage,
                },
            }).catch((dbError) => {
                logger.error(
                    { ...logContext, err: dbError },
                    "Failed to update outbox error"
                );
            });
        }
    }
}

// Start publisher polling
async function startOutboxPublisher() {
    logger.info("Outbox publisher started...");

    while (isRunning) {
        try {
            await recoverStaleEvents();
            await recoverStuckJobs();
            await publishPendingEvents();
        } catch (error) {
            logger.error(
                { err: error },
                "Outbox polling failed"
            );
        }

        if (isRunning) {
            await new Promise((resolve) =>
                setTimeout(resolve, POLL_INTERVAL)
            );
        }
    }
}

// Graceful shutdown
async function shutdown(signal: string) {
    logger.info(
        `${signal} received. Shutting down outbox publisher...`
    );

    isRunning = false;
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

const isMain =
    process.argv[1] &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
    try {
        await startOutboxPublisher();
    } catch (error) {
        logger.error(
            { err: error },
            "Outbox publisher stopped unexpectedly"
        );
        process.exitCode = 1;
    } finally {
        clearInterval(heartbeatTimer);

        try {
            await heartbeatRedis.del(
                "taskforge:health:outbox-publisher"
            );

            logger.info("Outbox publisher heartbeat removed.");
        } catch (error) {
            logger.error(
                { err: error },
                "Failed to remove outbox publisher heartbeat"
            );
        }

        await Promise.all([
            jobQueue.close(),
            deadLetterQueue.close(),
            prisma.$disconnect(),
            heartbeatRedis.quit(),
        ]);

        logger.info("Outbox publisher stopped.");
    }
}
export { heartbeatRedis, heartbeatTimer };