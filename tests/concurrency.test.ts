
import { describe, it, expect, afterAll } from "vitest";
import { Queue } from "bullmq";
import prisma from "../src/lib/prisma.js";
import {
    createTaskWorker,
    worker as defaultWorker,
    heartbeatRedis,
    heartbeatTimer,
} from "../src/workers/worker.js";
import { processTask } from "../src/workers/task-processor.js";

const connection = {
    host: process.env.REDIS_HOST || "localhost",
    port: Number(process.env.REDIS_PORT || 6379),
};

const sleep = (ms: number) =>
    new Promise(resolve => setTimeout(resolve, ms));

async function createTestUser() {
    return prisma.user.create({
        data: {
            email: `concurrency-${Date.now()}-${Math.random()}@example.com`,
            name: "Concurrency Test User",
        },
    });
}

async function createTestJobs(
    userId: string,
    count: number,
    prefix: string,
    priority: "HIGH" | "NORMAL" | "LOW" = "NORMAL"
) {
    return Promise.all(
        Array.from({ length: count }, (_, index) =>
            prisma.job.create({
                data: {
                    userId,
                    title: `${prefix}-${index + 1}`,
                    payload: {
                        durationMs: 100,
                    },
                    status: "PENDING",
                    priority,
                },
            })
        )
    );
}

async function waitForCompletion(
    jobIds: string[],
    timeoutMs = 30_000
) {
    const start = Date.now();

    while (Date.now() - start < timeoutMs) {
        const jobs = await prisma.job.findMany({
            where: {
                id: { in: jobIds },
            },
        });

        if (
            jobs.length === jobIds.length &&
            jobs.every(job => job.status === "COMPLETED")
        ) {
            return jobs;
        }

        await sleep(100);
    }

    throw new Error("Jobs did not all complete before timeout");
}

async function cleanup(
    queue: Queue,
    workers: ReturnType<typeof createTaskWorker>[],
    jobIds: string[],
    userId: string
) {
    for (const testWorker of workers) {
        await testWorker.close();
    }

    await queue.obliterate({ force: true }).catch(() => { });
    await queue.close();

    if (jobIds.length > 0) {
        await prisma.job.deleteMany({
            where: {
                id: { in: jobIds },
            },
        });
    }

    await prisma.user.deleteMany({
        where: { id: userId },
    });
}

describe("Concurrent Job Processing", () => {
    afterAll(async () => {
        await defaultWorker.close();

        clearInterval(heartbeatTimer);

        await heartbeatRedis.del("taskforge:health:worker");
        await heartbeatRedis.quit();
    });

    it("should process 20 jobs with concurrency 5 without duplicate attempts", async () => {
        const queueName = `taskforge-batch-${Date.now()}`;
        const queue = new Queue(queueName, { connection });

        let userId = "";
        let jobs: Awaited<ReturnType<typeof createTestJobs>> = [];
        const workers: ReturnType<typeof createTaskWorker>[] = [];

        try {
            const user = await createTestUser();
            userId = user.id;

            jobs = await createTestJobs(
                userId,
                20,
                "batch-job"
            );

            const testWorker = createTaskWorker(
                processTask,
                queueName,
                30_000,
                5
            );

            workers.push(testWorker);

            // Queue all 20 jobs.
            await Promise.all(
                jobs.map(job =>
                    queue.add(
                        "process-job",
                        { jobId: job.id },
                        {
                            jobId: `batch-${job.id}`,
                            attempts: 1,
                        }
                    )
                )
            );

            // Wait until all database jobs complete.
            await waitForCompletion(
                jobs.map(job => job.id)
            );

            const attempts = await prisma.jobAttempt.findMany({
                where: {
                    jobId: {
                        in: jobs.map(job => job.id),
                    },
                },
            });

            expect(attempts).toHaveLength(20);

            for (const job of jobs) {
                const jobAttempts = attempts.filter(
                    attempt => attempt.jobId === job.id
                );

                expect(jobAttempts).toHaveLength(1);
                expect(jobAttempts[0].attemptNumber).toBe(1);
                expect(jobAttempts[0].status).toBe("SUCCEEDED");
            }

            const completedJobs = await prisma.job.count({
                where: {
                    id: {
                        in: jobs.map(job => job.id),
                    },
                    status: "COMPLETED",
                },
            });

            expect(completedJobs).toBe(20);
        } finally {
            if (userId) {
                await cleanup(
                    queue,
                    workers,
                    jobs.map(job => job.id),
                    userId
                );
            } else {
                for (const testWorker of workers) {
                    await testWorker.close();
                }

                await queue.close();
            }
        }
    });

    it("should prevent duplicate execution when two workers compete for the same jobs", async () => {
        const queueName = `taskforge-competing-${Date.now()}`;
        const queue = new Queue(queueName, { connection });

        let userId = "";
        let jobs: Awaited<ReturnType<typeof createTestJobs>> = [];
        const workers: ReturnType<typeof createTaskWorker>[] = [];

        try {
            const user = await createTestUser();
            userId = user.id;

            jobs = await createTestJobs(
                userId,
                10,
                "competing-job"
            );

            // Both workers consume the same queue.
            const worker1 = createTaskWorker(
                processTask,
                queueName,
                30_000,
                5
            );

            const worker2 = createTaskWorker(
                processTask,
                queueName,
                30_000,
                5
            );

            workers.push(worker1, worker2);

            // Add two distinct queue entries for each database job.
            // Both entries reference the same PostgreSQL job ID.
            await Promise.all(
                jobs.flatMap((job, index) => [
                    queue.add(
                        "process-job",
                        { jobId: job.id },
                        {
                            jobId: `competing-${index}-a`,
                            attempts: 1,
                        }
                    ),
                    queue.add(
                        "process-job",
                        { jobId: job.id },
                        {
                            jobId: `competing-${index}-b`,
                            attempts: 1,
                        }
                    ),
                ])
            );

            await waitForCompletion(
                jobs.map(job => job.id)
            );

            const attempts = await prisma.jobAttempt.findMany({
                where: {
                    jobId: {
                        in: jobs.map(job => job.id),
                    },
                },
            });

            // 20 queue entries, but only 10 actual executions.
            expect(attempts).toHaveLength(10);

            for (const job of jobs) {
                const jobAttempts = attempts.filter(
                    attempt => attempt.jobId === job.id
                );

                expect(jobAttempts).toHaveLength(1);
                expect(jobAttempts[0].status).toBe("SUCCEEDED");
            }

            const completedJobs = await prisma.job.count({
                where: {
                    id: {
                        in: jobs.map(job => job.id),
                    },
                    status: "COMPLETED",
                },
            });

            expect(completedJobs).toBe(10);
        } finally {
            if (userId) {
                await cleanup(
                    queue,
                    workers,
                    jobs.map(job => job.id),
                    userId
                );
            } else {
                for (const testWorker of workers) {
                    await testWorker.close();
                }

                await queue.close();
            }
        }
    });

    it("should process HIGH priority before NORMAL and LOW", async () => {
        const queueName = `taskforge-priority-${Date.now()}`;
        const queue = new Queue(queueName, { connection });

        let userId = "";
        let jobs: Awaited<ReturnType<typeof createTestJobs>> = [];
        const workers: ReturnType<typeof createTaskWorker>[] = [];

        const executionOrder: string[] = [];

        try {
            const user = await createTestUser();
            userId = user.id;

            // Create jobs with different priorities.
            const lowJob = await createTestJobs(
                userId,
                1,
                "low-job",
                "LOW"
            );

            const normalJob = await createTestJobs(
                userId,
                1,
                "normal-job",
                "NORMAL"
            );

            const highJob = await createTestJobs(
                userId,
                1,
                "high-job",
                "HIGH"
            );

            jobs = [...lowJob, ...normalJob, ...highJob];

            await prisma.job.update({
                where: { id: lowJob[0].id },
                data: { payload: { label: "LOW", durationMs: 100 } },
            });

            await prisma.job.update({
                where: { id: normalJob[0].id },
                data: { payload: { label: "NORMAL", durationMs: 100 } },
            });

            await prisma.job.update({
                where: { id: highJob[0].id },
                data: { payload: { label: "HIGH", durationMs: 100 } },
            });

            // Pause queue before adding jobs.
            await queue.pause();

            // Record the order in which the processor starts each job.
            const priorityProcessor: typeof processTask = async (
                payload,
                signal
            ) => {
                const task = payload as { label?: string };

                executionOrder.push(task.label || "unknown");

                return processTask(payload, signal);
            };

            // One worker ensures jobs execute sequentially.
            const priorityWorker = createTaskWorker(
                priorityProcessor,
                queueName,
                30_000,
                1
            );

            workers.push(priorityWorker);

            // Enqueue in LOW -> NORMAL -> HIGH order.
            await queue.add(
                "process-job",
                { jobId: lowJob[0].id },
                {
                    jobId: "priority-low",
                    priority: 10,
                    attempts: 1,
                }
            );

            await queue.add(
                "process-job",
                { jobId: normalJob[0].id },
                {
                    jobId: "priority-normal",
                    priority: 5,
                    attempts: 1,
                }
            );

            await queue.add(
                "process-job",
                { jobId: highJob[0].id },
                {
                    jobId: "priority-high",
                    priority: 1,
                    attempts: 1,
                }
            );

            // Resume processing after all jobs are waiting.
            await queue.resume();

            await waitForCompletion(
                jobs.map(job => job.id)
            );

            expect(executionOrder).toEqual([
                "HIGH",
                "NORMAL",
                "LOW",
            ]);

            for (const job of jobs) {
                const attemptCount = await prisma.jobAttempt.count({
                    where: { jobId: job.id },
                });

                expect(attemptCount).toBe(1);
            }
        } finally {
            if (userId) {
                await cleanup(
                    queue,
                    workers,
                    jobs.map(job => job.id),
                    userId
                );
            } else {
                for (const testWorker of workers) {
                    await testWorker.close();
                }

                await queue.close();
            }
        }
    });
});
