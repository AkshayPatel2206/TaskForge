import { describe, it, expect, afterAll } from "vitest";
import prisma from "../src/lib/prisma.js";
import { jobQueue, deadLetterQueue } from "../src/lib/queue.js";
import { Queue } from "bullmq";
import {
    worker,
    heartbeatRedis,
    heartbeatTimer,
    createTaskWorker,
} from "../src/workers/worker.js";

describe("Worker - Successful Processing", () => {
    it("should complete a pending job and record a successful attempt", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;
        const queueJobId = `worker-test-${Date.now()}`;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `worker-test-${Date.now()}@example.com`,
                    name: "Worker Test User",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    title: "Worker Integration Test",
                    payload: { task: "test" },
                    userId: user.id,
                },
            });

            jobId = job.id;

            await worker.waitUntilReady();

            const completed = new Promise<void>((resolve, reject) => {
                const timeout = setTimeout(() => {
                    worker.off("completed", onCompleted);
                    reject(new Error("Worker did not complete the job in time"));
                }, 8000);

                const onCompleted = (bullJob: any) => {
                    if (bullJob.data.jobId === jobId) {
                        clearTimeout(timeout);
                        worker.off("completed", onCompleted);
                        resolve();
                    }
                };

                worker.on("completed", onCompleted);
            });

            await jobQueue.add(
                "process-job",
                {
                    jobId: job.id,
                    correlationId: "worker-test-correlation",
                },
                {
                    jobId: queueJobId,
                    attempts: 1,
                    removeOnComplete: true,
                }
            );

            await completed;

            const updatedJob = await prisma.job.findUnique({
                where: { id: job.id },
            });

            expect(updatedJob?.status).toBe("COMPLETED");
            expect(updatedJob?.result).toEqual({
                message: "Job processed successfully",
            });

            const attempts = await prisma.jobAttempt.findMany({
                where: { jobId: job.id },
            });

            expect(attempts).toHaveLength(1);
            expect(attempts[0].status).toBe("SUCCEEDED");
            expect(attempts[0].attemptNumber).toBe(1);
            expect(attempts[0].finishedAt).not.toBeNull();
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

            await jobQueue.remove(queueJobId).catch(() => { });
        }
    });
    describe("Worker - Rate Limiting", () => {
        it("should have a rate limit of 10 jobs per second", () => {
            expect(worker.opts.limiter).toEqual({
                max: 10,
                duration: 1000,
            });
        });
    });
    describe("Worker - Rate Limiting Integration", () => {
        it("should delay the 11th job until the rate limit window resets", async () => {
            const queueName = `rate-limit-test-${Date.now()}`;

            const testQueue = new Queue(queueName, {
                connection: {
                    host: process.env.REDIS_HOST || "localhost",
                    port: Number(process.env.REDIS_PORT || 6379),
                },
            });

            const startTimes: number[] = [];
            const jobIds: string[] = [];

            let userId: string | undefined;

            const testWorker = createTaskWorker(
                async () => {
                    await new Promise(resolve => setTimeout(resolve, 50));

                    return { message: "Rate limit test completed" };
                },
                queueName
            );

            try {
                const user = await prisma.user.create({
                    data: {
                        email: `rate-limit-${Date.now()}@example.com`,
                        name: "Rate Limit Test User",
                    },
                });

                userId = user.id;

                await testWorker.waitUntilReady();

                const completed = new Promise<void>((resolve, reject) => {
                    let completedCount = 0;

                    const timeout = setTimeout(() => {
                        testWorker.off("completed", onCompleted);
                        reject(new Error("Rate limit test timed out"));
                    }, 15000);

                    const onCompleted = () => {
                        completedCount++;

                        if (completedCount === 11) {
                            clearTimeout(timeout);
                            testWorker.off("completed", onCompleted);
                            resolve();
                        }
                    };

                    testWorker.on("completed", onCompleted);
                });

                testWorker.on("active", () => {
                    startTimes.push(Date.now());
                });

                for (let i = 0; i < 11; i++) {
                    const job = await prisma.job.create({
                        data: {
                            title: `Rate Limit Job ${i}`,
                            userId: user.id,
                        },
                    });

                    jobIds.push(job.id);

                    await testQueue.add(
                        "process-job",
                        {
                            jobId: job.id,
                            correlationId: `rate-limit-${i}`,
                        },
                        {
                            jobId: `rate-limit-${job.id}`,
                            attempts: 1,
                            removeOnComplete: true,
                        }
                    );
                }

                await completed;

                expect(startTimes).toHaveLength(11);

                const timeDifference = startTimes[10] - startTimes[0];

                expect(timeDifference).toBeGreaterThanOrEqual(900);
            } finally {
                await testWorker.close();

                await testQueue.obliterate({ force: true }).catch(() => { });
                await testQueue.close();

                if (jobIds.length > 0) {
                    await prisma.jobAttempt.deleteMany({
                        where: { jobId: { in: jobIds } },
                    });

                    await prisma.job.deleteMany({
                        where: { id: { in: jobIds } },
                    });
                }

                if (userId) {
                    await prisma.user.deleteMany({
                        where: { id: userId },
                    });
                }
            }
        });
    });
});
afterAll(async () => {
    await worker.close();

    clearInterval(heartbeatTimer);

    await heartbeatRedis.del("taskforge:health:worker");
    await heartbeatRedis.quit();
});