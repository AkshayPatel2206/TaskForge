
import { describe, it, expect, afterAll } from "vitest";
import { Queue } from "bullmq";
import prisma from "../src/lib/prisma.js";
import {
    worker,
    createTaskWorker,
    heartbeatRedis,
    heartbeatTimer,
} from "../src/workers/worker.js";
import { jobQueue, deadLetterQueue } from "../src/lib/queue.js";
const queueName = "taskforge-worker-retry-test";

const connection = {
    host: process.env.REDIS_HOST || "localhost",
    port: Number(process.env.REDIS_PORT || 6379),
};

const testQueue = new Queue(queueName, { connection });

const retryWorker = createTaskWorker(
    async () => {
        throw new Error("Intentional test failure");
    },
    queueName
);

describe("Worker - Retry and Dead Letter Queue", () => {
    it("should retry failed jobs and send them to the DLQ", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        const queueJobId = `worker-retry-test-${Date.now()}`;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `worker-retry-${Date.now()}@example.com`,
                    name: "Worker Retry Test User",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    title: "Worker Retry Integration Test",
                    payload: { task: "fail-test" },
                    userId: user.id,
                },
            });

            jobId = job.id;

            await retryWorker.waitUntilReady();
            await testQueue.waitUntilReady();

            const finalFailure = new Promise<void>((resolve, reject) => {
                const timeout = setTimeout(() => {
                    retryWorker.off("failed", onFailed);
                    reject(new Error("Job did not fail after retries"));
                }, 15000);

                const onFailed = (bullJob: any) => {
                    if (
                        bullJob?.data.jobId === jobId &&
                        bullJob.attemptsMade === 3
                    ) {
                        clearTimeout(timeout);
                        retryWorker.off("failed", onFailed);
                        resolve();
                    }
                };

                retryWorker.on("failed", onFailed);
            });

            await testQueue.add(
                "process-job",
                {
                    jobId: job.id,
                    correlationId: "worker-retry-test",
                },
                {
                    jobId: queueJobId,
                    attempts: 3,
                    backoff: {
                        type: "exponential",
                        delay: 10,
                    },
                    removeOnFail: true,
                }
            );

            await finalFailure;

            const updatedJob = await prisma.job.findUnique({
                where: { id: job.id },
            });

            expect(updatedJob?.status).toBe("FAILED");
            expect(updatedJob?.deadLetteredAt).not.toBeNull();
            expect(updatedJob?.deadLetterError).toBeNull();

            const deadLetterJob = await deadLetterQueue.getJob(
                `${jobId}-dead-letter-3`
            );

            expect(deadLetterJob).toBeDefined();
            expect(deadLetterJob?.data.jobId).toBe(jobId);
            expect(deadLetterJob?.data.errorMessage).toBe(
                "Intentional test failure"
            );
            expect(deadLetterJob?.data.attemptsMade).toBe(3);

            const attempts = await prisma.jobAttempt.findMany({
                where: { jobId: job.id },
                orderBy: { attemptNumber: "asc" },
            });

            expect(attempts).toHaveLength(3);

            for (const attempt of attempts) {
                expect(attempt.status).toBe("FAILED");
                expect(attempt.errorMessage).toBe(
                    "Intentional test failure"
                );
                expect(attempt.finishedAt).not.toBeNull();
            }

            expect(attempts.map((attempt) => attempt.attemptNumber)).toEqual([
                1,
                2,
                3,
            ]);
        } finally {
            if (jobId) {
                await prisma.jobAttempt.deleteMany({
                    where: { jobId },
                });

                await prisma.job.deleteMany({
                    where: { id: jobId },
                });
            }

            if (userId) {
                await prisma.user.deleteMany({
                    where: { id: userId },
                });
            }

            if (jobId) {
                await deadLetterQueue
                    .remove(`${jobId}-dead-letter-3`)
                    .catch(() => { });
            }

            await testQueue.remove(queueJobId).catch(() => { });
            await testQueue.clean(0, 100, "failed").catch(() => { });
        }
    });
});

afterAll(async () => {
    await retryWorker.close();
    await worker.close();

    await testQueue.close();

    clearInterval(heartbeatTimer);

    await heartbeatRedis.del("taskforge:health:worker");
    await heartbeatRedis.quit();
});
