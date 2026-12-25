
import "dotenv/config";
import logger from "../lib/logger.js";
import { Worker } from "bullmq";
import prisma from "../lib/prisma.js";
import { deadLetterQueue } from "../lib/queue.js";
import { Redis } from "ioredis";
import { processTask } from "./task-processor.js";

// Worker heartbeat connection
const heartbeatRedis = new Redis({
    host: process.env.REDIS_HOST || "localhost",
    port: Number(process.env.REDIS_PORT || 6379),
});

heartbeatRedis.on("error", (error) => {
    logger.error({ err: error }, "Worker heartbeat Redis error");
});

// Update heartbeat every 10 seconds
const HEARTBEAT_INTERVAL = 10_000;
const HEARTBEAT_TTL = 30;
const SHUTDOWN_TIMEOUT = 30_000;
const JOB_TIMEOUT = 30_000;

async function updateWorkerHeartbeat() {
    try {
        await heartbeatRedis.set(
            "taskforge:health:worker",
            new Date().toISOString(),
            "EX",
            HEARTBEAT_TTL
        );
    } catch (error) {
        logger.error(
            { err: error },
            "Failed to update worker heartbeat"
        );
    }
}

// Send first heartbeat immediately
void updateWorkerHeartbeat();

// Continue sending heartbeat every 10 seconds
const heartbeatTimer = setInterval(() => {
    void updateWorkerHeartbeat();
}, HEARTBEAT_INTERVAL);


function createTaskWorker(
    taskProcessor: typeof processTask = processTask,
    queueName: string = "taskforge-jobs",
    jobTimeoutMs: number = JOB_TIMEOUT,
    concurrency: number = 5
) {
    return new Worker(
        queueName,
        async (bullJob) => {
            const { jobId, correlationId } = bullJob.data as {
                jobId: string;
                correlationId?: string;
            };

            const logContext = { jobId, correlationId };

            logger.info(logContext, "Worker started processing job");

            const job = await prisma.job.findUnique({
                where: { id: jobId },
            });

            if (!job) {
                logger.warn(
                    logContext,
                    "Skipping job because it was not found in PostgreSQL (likely deleted)"
                );
                return;
            }

            if (job.status !== "PENDING") {
                logger.warn(
                    { ...logContext, status: job.status },
                    "Skipping job because it is not pending"
                );
                return;
            }

            const updated = await prisma.job.updateMany({
                where: {
                    id: jobId,
                    status: "PENDING",
                },
                data: {
                    status: "RUNNING",
                },
            });

            if (updated.count === 0) {
                logger.warn(logContext, "Job was already claimed or changed");
                return;
            }

            const prevAttempts = await prisma.jobAttempt.count({
                where: { jobId },
            });

            const attemptNumber = prevAttempts + 1;

            const attempt = await prisma.jobAttempt.create({
                data: {
                    jobId,
                    attemptNumber,
                    status: "RUNNING",
                    startedAt: new Date(),
                },
            });

            logger.info(
                {
                    ...logContext,
                    attemptNumber,
                    maxAttempts: bullJob.opts.attempts ?? 1,
                    attemptDurationMs:
                        Date.now() - attempt.startedAt.getTime(),
                    willRetry: false,
                },
                "Job completed successfully"
            );


            try {

                const controller = new AbortController();

                const timeout = setTimeout(() => {
                    logger.warn(
                        { ...logContext, timeout: jobTimeoutMs },
                        "Job execution timed out. Aborting task."
                    );

                    controller.abort(
                        new Error(`Job timed out after ${jobTimeoutMs}ms`)
                    );
                }, jobTimeoutMs);

                let result: Awaited<ReturnType<typeof taskProcessor>>;

                try {
                    result = await taskProcessor(
                        job.payload,
                        controller.signal
                    );
                } finally {
                    clearTimeout(timeout);
                }

                await prisma.$transaction([
                    prisma.jobAttempt.update({
                        where: { id: attempt.id },
                        data: {
                            status: "SUCCEEDED",
                            finishedAt: new Date(),
                        },
                    }),

                    prisma.job.update({
                        where: { id: jobId },
                        data: {
                            status: "COMPLETED",
                            result: result,
                        },
                    }),
                ]);

                logger.info(
                    { ...logContext, attemptNumber },
                    "Job completed successfully"
                );

            } catch (error) {
                const errorMessage =
                    error instanceof Error
                        ? error.message
                        : "Unknown processing error";

                const maxAttempts = bullJob.opts.attempts ?? 1;
                const isLastAttempt =
                    bullJob.attemptsMade + 1 >= maxAttempts;

                await prisma.$transaction([
                    prisma.jobAttempt.update({
                        where: { id: attempt.id },
                        data: {
                            status: "FAILED",
                            errorMessage,
                            finishedAt: new Date(),
                        },
                    }),

                    prisma.job.update({
                        where: { id: jobId },
                        data: {
                            status: isLastAttempt ? "FAILED" : "PENDING",
                        },
                    }),
                ]);

                const currentAttempt = bullJob.attemptsMade + 1;
                const willRetry = !isLastAttempt;

                logger.error({
                    ...logContext,
                    err: error,
                    attemptNumber: currentAttempt,
                    maxAttempts,
                    willRetry,
                    attemptDurationMs:
                        Date.now() - attempt.startedAt.getTime(),
                },
                    willRetry
                        ? "Job attempt failed. Retry expected."
                        : "Job exhausted all retry attempts."

                )

                if (isLastAttempt) {
                    try {
                        await deadLetterQueue.add(
                            "dead-letter-job",
                            {
                                jobId,
                                correlationId,
                                errorMessage,
                                failedAt: new Date().toISOString(),
                                attemptsMade: bullJob.attemptsMade + 1,
                            },
                            {
                                jobId: `${jobId}-dead-letter-${attemptNumber}`,
                            }
                        );

                        await prisma.job.update({
                            where: { id: jobId },
                            data: {
                                deadLetteredAt: new Date(),
                                deadLetterError: null,
                            },
                        });

                        logger.warn(
                            {
                                ...logContext,
                                errorMessage,
                                attemptNumber: bullJob.attemptsMade + 1,
                                maxAttempts,
                                deadLetteredAt: new Date().toISOString(),
                                queueName: "taskforge-dead-letter",
                            },
                            "Job moved to dead-letter queue"
                        );

                    } catch (dlqError) {
                        const dlqErrorMessage =
                            dlqError instanceof Error
                                ? dlqError.message
                                : "Unknown DLQ delivery error";

                        await prisma.job.update({
                            where: { id: jobId },
                            data: {
                                deadLetterError: dlqErrorMessage,
                            },
                        });

                        logger.error(
                            { ...logContext, err: dlqError },
                            "Failed to enqueue job in dead-letter queue"
                        );
                    }
                }

                throw error;
            }
        },
        {
            connection: {
                host: process.env.REDIS_HOST || "localhost",
                port: Number(process.env.REDIS_PORT || 6379),
            },
            concurrency,
            limiter: {
                max: 10,
                duration: 1000,
            }
        }
    );
}

const worker = createTaskWorker();

// BullMQ events

worker.on("completed", (job) => {
    logger.info(
        {
            jobId: job.data.jobId,
            correlationId: job.data.correlationId,
            queueJobId: job.id,
        },
        "Queue job completed"
    );
});

worker.on("failed", (job, error) => {
    logger.error(
        {
            jobId: job?.data.jobId,
            correlationId: job?.data.correlationId,
            queueJobId: job?.id,
            err: error,
        },
        "Queue job failed"
    );
});

worker.on("error", (error) => {
    logger.error({ err: error }, "Worker encountered an error");
});

logger.info("TaskForge worker is running");




// Graceful shutdown


let isShuttingDown = false;

async function gracefulShutdown(signal: string) {
    if (isShuttingDown) return;
    isShuttingDown = true;

    logger.info(`${signal} received. Shutting down worker...`);

    const shutdownTimer = setTimeout(() => {
        logger.fatal("Worker shutdown timed out. Forcing exit.");
        process.exit(1);
    }, SHUTDOWN_TIMEOUT);

    try {
        await worker.close();
        logger.info("Worker closed successfully.");

        clearInterval(heartbeatTimer);

        await heartbeatRedis.del("taskforge:health:worker");
        await heartbeatRedis.quit();

        logger.info("Worker heartbeat stopped successfully.");

        await prisma.$disconnect();
        logger.info("Prisma disconnected successfully.");

        clearTimeout(shutdownTimer);

        logger.info("Worker shut down gracefully.");
        process.exit(0);

    } catch (error) {
        clearTimeout(shutdownTimer);

        logger.error(
            { err: error },
            "Error during graceful shutdown"
        );

        process.exit(1);
    }
}


process.on("SIGINT", () => void gracefulShutdown("SIGINT"));
process.on("SIGTERM", () => void gracefulShutdown("SIGTERM"));


export { createTaskWorker, worker, heartbeatRedis, heartbeatTimer };