import { describe, it, expect, afterAll, vi } from "vitest";
import { Queue } from "bullmq";
import prisma from "../src/lib/prisma.js";
import logger from "../src/lib/logger.js";
import { jobQueue, deadLetterQueue } from "../src/lib/queue.js";
import {
    createTaskWorker,
    worker as defaultWorker,
    heartbeatRedis,
    heartbeatTimer,
} from "../src/workers/worker.js";
import { processTask } from "../src/workers/task-processor.js";
import {
    publishPendingEvents,
    recoverStuckJobs,
    heartbeatRedis as publisherRedis,
    heartbeatTimer as publisherHeartbeatTimer,
} from "../src/workers/outbox-publisher.js";

const connection = {
    host: process.env.REDIS_HOST || "localhost",
    port: Number(process.env.REDIS_PORT || 6379),
};

const sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));

async function waitForJob(
    jobId: string,
    condition: (job: NonNullable<Awaited<ReturnType<typeof prisma.job.findUnique>>>) => boolean,
    timeoutMs = 20_000
) {
    const start = Date.now();

    while (Date.now() - start < timeoutMs) {
        const job = await prisma.job.findUnique({
            where: { id: jobId },
        });

        if (job && condition(job)) {
            return job;
        }

        await sleep(50);
    }

    throw new Error(`Job ${jobId} did not reach expected state within ${timeoutMs}ms`);
}

describe("Failure and Recovery Scenarios", () => {
    afterAll(async () => {
        await defaultWorker.close();

        clearInterval(heartbeatTimer);
        clearInterval(publisherHeartbeatTimer);

        await Promise.all([
            heartbeatRedis.del("taskforge:health:worker"),
            publisherRedis.del("taskforge:health:outbox-publisher"),
        ]);

        await Promise.all([
            heartbeatRedis.quit(),
            publisherRedis.quit(),
            jobQueue.close(),
            deadLetterQueue.close(),
        ]);
    });

    it("should abort a timed-out attempt, mark it FAILED, and succeed on retry", async () => {
        const queueName = `timeout-retry-${Date.now()}`;
        const queue = new Queue(queueName, { connection });
        const warnSpy = vi.spyOn(logger, "warn");

        let callCount = 0;
        const timeoutWorker = createTaskWorker(
            async (_payload, signal) => {
                callCount++;
                const durationMs = callCount === 1 ? 500 : 20;
                return processTask({ durationMs }, signal);
            },
            queueName,
            100
        );

        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `timeout-retry-${Date.now()}@example.com`,
                    name: "Timeout Retry User",
                },
            });
            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    userId: user.id,
                    title: "Timeout Then Succeed Job",
                    payload: { durationMs: 500 },
                },
            });
            jobId = job.id;

            await timeoutWorker.waitUntilReady();

            await queue.add(
                "process-job",
                {
                    jobId: job.id,
                    correlationId: "timeout-retry-test",
                },
                {
                    jobId: `timeout-${job.id}`,
                    attempts: 2,
                    backoff: {
                        type: "fixed",
                        delay: 50,
                    },
                    removeOnComplete: true,
                }
            );

            const completedJob = await waitForJob(
                job.id,
                (current) => current.status === "COMPLETED"
            );

            expect(completedJob.status).toBe("COMPLETED");
            expect(completedJob.result).toEqual({
                message: "Job processed successfully",
            });

            const attempts = await prisma.jobAttempt.findMany({
                where: { jobId: job.id },
                orderBy: { attemptNumber: "asc" },
            });

            expect(attempts).toHaveLength(2);
            expect(attempts[0].status).toBe("FAILED");
            expect(attempts[0].errorMessage).toBe("Job timed out after 100ms");
            expect(attempts[0].finishedAt).not.toBeNull();

            expect(attempts[1].status).toBe("SUCCEEDED");
            expect(attempts[1].finishedAt).not.toBeNull();

            const timeoutLog = warnSpy.mock.calls.find(
                ([, message]) => message === "Job execution timed out. Aborting task."
            );
            expect(timeoutLog).toBeDefined();
        } finally {
            warnSpy.mockRestore();

            await timeoutWorker.close();
            await queue.obliterate({ force: true }).catch(() => { });
            await queue.close();

            if (jobId) {
                await prisma.jobAttempt.deleteMany({ where: { jobId } });
                await prisma.job.deleteMany({ where: { id: jobId } });
            }

            if (userId) {
                await prisma.user.deleteMany({ where: { id: userId } });
            }
        }
    });

    it("should skip deleted and cancelled jobs without creating attempts or DLQ entries", async () => {
        const queueName = `skip-deleted-cancelled-${Date.now()}`;
        const queue = new Queue(queueName, { connection });
        const testWorker = createTaskWorker(processTask, queueName);

        let userId: string | undefined;
        let cancelledJobId: string | undefined;
        const missingJobId = `missing-job-${Date.now()}`;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `skip-worker-${Date.now()}@example.com`,
                    name: "Skip Worker Test User",
                },
            });
            userId = user.id;

            const cancelledJob = await prisma.job.create({
                data: {
                    userId: user.id,
                    title: "Cancelled Before Worker",
                    status: "CANCELLED",
                    payload: { durationMs: 10 },
                },
            });
            cancelledJobId = cancelledJob.id;

            await testWorker.waitUntilReady();

            const completedIds = new Set<string>();
            const bothHandled = new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => {
                    testWorker.off("completed", onCompleted);
                    reject(new Error("Worker did not skip deleted/cancelled jobs in time"));
                }, 10_000);

                const onCompleted = (bullJob: { data: { jobId: string } }) => {
                    completedIds.add(bullJob.data.jobId);
                    if (
                        completedIds.has(missingJobId) &&
                        completedIds.has(cancelledJob.id)
                    ) {
                        clearTimeout(timer);
                        testWorker.off("completed", onCompleted);
                        resolve();
                    }
                };

                testWorker.on("completed", onCompleted);
            });

            await queue.add(
                "process-job",
                { jobId: missingJobId },
                { jobId: missingJobId, attempts: 1, removeOnComplete: true }
            );

            await queue.add(
                "process-job",
                { jobId: cancelledJob.id },
                { jobId: cancelledJob.id, attempts: 1, removeOnComplete: true }
            );

            await bothHandled;

            const attemptsForMissing = await prisma.jobAttempt.findMany({
                where: { jobId: missingJobId },
            });
            expect(attemptsForMissing).toHaveLength(0);

            const attemptsForCancelled = await prisma.jobAttempt.findMany({
                where: { jobId: cancelledJob.id },
            });
            expect(attemptsForCancelled).toHaveLength(0);

            const unchangedCancelledJob = await prisma.job.findUnique({
                where: { id: cancelledJob.id },
            });
            expect(unchangedCancelledJob?.status).toBe("CANCELLED");

            const missingDlq = await deadLetterQueue.getJob(`${missingJobId}-dead-letter-1`);
            const cancelledDlq = await deadLetterQueue.getJob(`${cancelledJob.id}-dead-letter-1`);
            expect(missingDlq).toBeUndefined();
            expect(cancelledDlq).toBeUndefined();
        } finally {
            await testWorker.close();
            await queue.obliterate({ force: true }).catch(() => { });
            await queue.close();

            if (cancelledJobId) {
                await prisma.jobAttempt.deleteMany({ where: { jobId: cancelledJobId } });
                await prisma.job.deleteMany({ where: { id: cancelledJobId } });
            }

            if (userId) {
                await prisma.user.deleteMany({ where: { id: userId } });
            }
        }
    });

    it("should recover a stuck RUNNING job, republish it, and complete it via the worker", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;
        let retryQueueJobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `crash-recovery-e2e-${Date.now()}@example.com`,
                    name: "Crash Recovery E2E User",
                },
            });
            userId = user.id;

            const stuckAt = new Date(Date.now() - 120_000);

            const job = await prisma.job.create({
                data: {
                    userId: user.id,
                    title: "Crashed Worker Recovery Job",
                    status: "RUNNING",
                    recoveryCount: 0,
                    payload: { durationMs: 20 },
                    updatedAt: stuckAt,
                },
            });
            jobId = job.id;

            await prisma.jobAttempt.create({
                data: {
                    jobId: job.id,
                    attemptNumber: 1,
                    status: "RUNNING",
                    startedAt: stuckAt,
                },
            });

            await defaultWorker.waitUntilReady();

            // Step 1: Recover stuck job
            const recoveredCount = await recoverStuckJobs();
            expect(recoveredCount).toBe(1);

            const retryEvent = await prisma.outboxEvent.findFirst({
                where: {
                    eventType: "JOB_RETRIED",
                    payload: {
                        path: ["jobId"],
                        equals: job.id,
                    },
                },
            });
            expect(retryEvent).not.toBeNull();
            retryQueueJobId = `${job.id}-retry-${retryEvent!.id}`;

            // Step 2: Publish the recovery outbox event to BullMQ
            await publishPendingEvents();

            // Step 3: Wait for the worker to process and complete the recovered job
            const completedJob = await waitForJob(
                job.id,
                (current) => current.status === "COMPLETED"
            );

            expect(completedJob.status).toBe("COMPLETED");
            expect(completedJob.recoveryCount).toBe(1);

            const attempts = await prisma.jobAttempt.findMany({
                where: { jobId: job.id },
                orderBy: { attemptNumber: "asc" },
            });

            expect(attempts).toHaveLength(2);
            expect(attempts[0].status).toBe("FAILED");
            expect(attempts[0].errorMessage).toBe("Job recovered after worker timeout.");
            expect(attempts[1].status).toBe("SUCCEEDED");
            expect(attempts[1].attemptNumber).toBe(2);
        } finally {
            if (retryQueueJobId) {
                await jobQueue.remove(retryQueueJobId).catch(() => { });
            }

            if (jobId) {
                await prisma.outboxEvent.deleteMany({
                    where: {
                        payload: {
                            path: ["jobId"],
                            equals: jobId,
                        },
                    },
                });
                await prisma.jobAttempt.deleteMany({ where: { jobId } });
                await prisma.job.deleteMany({ where: { id: jobId } });
            }

            if (userId) {
                await prisma.user.deleteMany({ where: { id: userId } });
            }
        }
    });

    it("should fail and retry a webhook task when the endpoint returns an error status", async () => {
        const queueName = `webhook-failure-${Date.now()}`;
        const queue = new Queue(queueName, { connection });
        const testWorker = createTaskWorker(processTask, queueName);

        let attempt = 0;
        const fetchSpy = vi
            .spyOn(globalThis, "fetch")
            .mockImplementation(async () => {
                attempt++;
                if (attempt === 1) {
                    return new Response("Upstream error", { status: 502 });
                }
                return new Response(JSON.stringify({ ok: true }), { status: 200 });
            });

        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `webhook-retry-${Date.now()}@example.com`,
                    name: "Webhook Retry User",
                },
            });
            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    userId: user.id,
                    title: "Webhook Retry Test Job",
                    payload: {
                        type: "webhook",
                        url: "https://example.test/webhook",
                    },
                },
            });
            jobId = job.id;

            await testWorker.waitUntilReady();

            await queue.add(
                "process-job",
                {
                    jobId: job.id,
                    correlationId: "webhook-retry-test",
                },
                {
                    jobId: `webhook-${job.id}`,
                    attempts: 2,
                    backoff: {
                        type: "fixed",
                        delay: 50,
                    },
                    removeOnComplete: true,
                }
            );

            const completedJob = await waitForJob(
                job.id,
                (current) => current.status === "COMPLETED"
            );

            expect(completedJob.status).toBe("COMPLETED");
            expect(completedJob.result).toEqual({
                message: "Webhook executed successfully",
            });
            expect(fetchSpy).toHaveBeenCalledTimes(2);

            const attempts = await prisma.jobAttempt.findMany({
                where: { jobId: job.id },
                orderBy: { attemptNumber: "asc" },
            });

            expect(attempts).toHaveLength(2);
            expect(attempts[0].status).toBe("FAILED");
            expect(attempts[0].errorMessage).toBe("Webhook failed with status 502");
            expect(attempts[1].status).toBe("SUCCEEDED");
        } finally {
            fetchSpy.mockRestore();

            await testWorker.close();
            await queue.obliterate({ force: true }).catch(() => { });
            await queue.close();

            if (jobId) {
                await prisma.jobAttempt.deleteMany({ where: { jobId } });
                await prisma.job.deleteMany({ where: { id: jobId } });
            }

            if (userId) {
                await prisma.user.deleteMany({ where: { id: userId } });
            }
        }
    });
});
