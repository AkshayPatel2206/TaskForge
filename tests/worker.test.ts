import { describe, it, expect, afterAll } from "vitest";
import prisma from "../src/lib/prisma.js";
import { jobQueue, deadLetterQueue } from "../src/lib/queue.js";
import {
    worker,
    heartbeatRedis,
    heartbeatTimer,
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
});
afterAll(async () => {
    await worker.close();

    clearInterval(heartbeatTimer);

    await heartbeatRedis.del("taskforge:health:worker");
    await heartbeatRedis.quit();
});