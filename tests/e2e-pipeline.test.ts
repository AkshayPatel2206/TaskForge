
import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import prisma from "../src/lib/prisma.js";
import app from "../src/app.js";
import { jobQueue, deadLetterQueue } from "../src/lib/queue.js";
import {
    worker,
    heartbeatRedis,
    heartbeatTimer,
} from "../src/workers/worker.js";
import {
    publishPendingEvents,
    heartbeatRedis as publisherRedis,
    heartbeatTimer as publisherHeartbeatTimer,
} from "../src/workers/outbox-publisher.js";

const sleep = (ms: number) =>
    new Promise(resolve => setTimeout(resolve, ms));

async function waitForJob(
    jobId: string,
    condition: (job: any) => boolean,
    timeoutMs = 25_000
) {
    const start = Date.now();

    while (Date.now() - start < timeoutMs) {
        const job = await prisma.job.findUnique({
            where: { id: jobId },
        });

        if (job && condition(job)) {
            return job;
        }

        await sleep(100);
    }

    throw new Error(`Job ${jobId} did not reach the expected state`);
}

describe("E2E - Complete Job Pipeline", () => {
    afterAll(async () => {
        await worker.close();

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

    it("should create, publish and successfully process a job", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `e2e-success-${Date.now()}@example.com`,
                    name: "E2E Success User",
                },
            });

            userId = user.id;

            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            // Step 1: Create a job through the API.
            const createResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .send({
                    title: "E2E Successful Job",
                    payload: {
                        durationMs: 100,
                    },
                });

            expect(createResponse.status).toBe(201);
            expect(createResponse.body.success).toBe(true);

            jobId = createResponse.body.data.id;

            expect(jobId).toBeDefined();

            if (!jobId) {
                throw new Error("Expected job ID in create response");
            }

            // Step 2: Find the transactional outbox event.
            const event = await prisma.outboxEvent.findFirst({
                where: {
                    eventType: "JOB_CREATED",
                    payload: {
                        path: ["jobId"],
                        equals: jobId,
                    },
                },
            });

            expect(event).not.toBeNull();
            expect(event?.status).toBe("PENDING");

            // Step 3: Publish the event to BullMQ.
            await publishPendingEvents();

            const publishedEvent = await prisma.outboxEvent.findUnique({
                where: { id: event!.id },
            });

            expect(publishedEvent?.status).toBe("PUBLISHED");

            // Step 4: Wait for the real worker to complete the job.
            const completedJob = await waitForJob(
                jobId,
                job => job.status === "COMPLETED"
            );

            expect(completedJob.status).toBe("COMPLETED");
            expect(completedJob.result).toEqual({
                message: "Job processed successfully",
            });

            // Step 5: Verify the successful attempt.
            const attempts = await prisma.jobAttempt.findMany({
                where: { jobId },
            });

            expect(attempts).toHaveLength(1);
            expect(attempts[0].attemptNumber).toBe(1);
            expect(attempts[0].status).toBe("SUCCEEDED");
            expect(attempts[0].finishedAt).not.toBeNull();
        } finally {
            if (jobId) {
                await jobQueue.remove(jobId).catch(() => { });

                await prisma.outboxEvent.deleteMany({
                    where: {
                        payload: {
                            path: ["jobId"],
                            equals: jobId,
                        },
                    },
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
        }
    });

    it("should fail a job, move it to DLQ and successfully process a manual retry", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;
        let retryQueueJobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `e2e-retry-${Date.now()}@example.com`,
                    name: "E2E Retry User",
                },
            });

            userId = user.id;

            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            // Step 1: Create a job that will intentionally fail.
            const createResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .send({
                    title: "E2E Manual Retry Job",
                    payload: {
                        shouldFail: true,
                        durationMs: 10,
                    },
                });

            expect(createResponse.status).toBe(201);
            expect(createResponse.body.success).toBe(true);

            jobId = createResponse.body.data.id;

            expect(jobId).toBeDefined();

            if (!jobId) {
                throw new Error("Expected job ID in create response");
            }

            // Step 2: Publish the initial outbox event.
            const initialEvent = await prisma.outboxEvent.findFirst({
                where: {
                    eventType: "JOB_CREATED",
                    payload: {
                        path: ["jobId"],
                        equals: jobId,
                    },
                },
            });

            expect(initialEvent).not.toBeNull();

            await publishPendingEvents();

            const publishedInitialEvent =
                await prisma.outboxEvent.findUnique({
                    where: { id: initialEvent!.id },
                });

            expect(publishedInitialEvent?.status).toBe("PUBLISHED");

            // Step 3: Wait for all three attempts and DLQ delivery.
            const failedJob = await waitForJob(
                jobId,
                job =>
                    job.status === "FAILED" &&
                    job.deadLetteredAt !== null,
                30_000
            );

            expect(failedJob.status).toBe("FAILED");
            expect(failedJob.deadLetteredAt).not.toBeNull();

            const failedAttempts = await prisma.jobAttempt.findMany({
                where: { jobId },
                orderBy: { attemptNumber: "asc" },
            });

            expect(failedAttempts).toHaveLength(3);

            for (let i = 0; i < failedAttempts.length; i++) {
                expect(failedAttempts[i].attemptNumber).toBe(i + 1);
                expect(failedAttempts[i].status).toBe("FAILED");
            }

            // Verify that the job reached the dead-letter queue.
            const dlqJob = await deadLetterQueue.getJob(
                `${jobId}-dead-letter-3`
            );

            expect(dlqJob).toBeDefined();
            expect(dlqJob?.data.jobId).toBe(jobId);

            // Step 4: Fix the payload before manual retry.
            await prisma.job.update({
                where: { id: jobId },
                data: {
                    payload: {
                        durationMs: 10,
                        shouldFail: false,
                    },
                },
            });

            // Step 5: Trigger manual retry through the API.
            const retryResponse = await request(app)
                .post(`/api/jobs/${jobId}/retry`)
                .set("Authorization", `Bearer ${token}`);

            expect(retryResponse.status).toBe(202);
            expect(retryResponse.body.success).toBe(true);
            expect(retryResponse.body.data.status).toBe("PENDING");

            // Step 6: Find and publish the JOB_RETRIED event.
            const retryEvent = await prisma.outboxEvent.findFirst({
                where: {
                    eventType: "JOB_RETRIED",
                    payload: {
                        path: ["jobId"],
                        equals: jobId,
                    },
                },
                orderBy: {
                    createdAt: "desc",
                },
            });

            expect(retryEvent).not.toBeNull();

            await publishPendingEvents();

            const publishedRetryEvent =
                await prisma.outboxEvent.findUnique({
                    where: { id: retryEvent!.id },
                });

            expect(publishedRetryEvent?.status).toBe("PUBLISHED");

            retryQueueJobId = `${jobId}-retry-${retryEvent!.id}`;

            // Step 7: Wait for the manually retried job to complete.
            const completedJob = await waitForJob(
                jobId,
                job => job.status === "COMPLETED"
            );

            expect(completedJob.status).toBe("COMPLETED");
            expect(completedJob.result).toEqual({
                message: "Job processed successfully",
            });

            // Step 8: Verify the fourth attempt succeeded.
            const finalAttempts = await prisma.jobAttempt.findMany({
                where: { jobId },
                orderBy: { attemptNumber: "asc" },
            });

            expect(finalAttempts).toHaveLength(4);
            expect(finalAttempts[0].status).toBe("FAILED");
            expect(finalAttempts[1].status).toBe("FAILED");
            expect(finalAttempts[2].status).toBe("FAILED");
            expect(finalAttempts[3].attemptNumber).toBe(4);
            expect(finalAttempts[3].status).toBe("SUCCEEDED");
        } finally {
            if (jobId) {
                await jobQueue.remove(jobId).catch(() => { });

                if (retryQueueJobId) {
                    await jobQueue.remove(retryQueueJobId).catch(() => { });
                }

                await deadLetterQueue.remove(
                    `${jobId}-dead-letter-3`
                ).catch(() => { });

                await prisma.outboxEvent.deleteMany({
                    where: {
                        payload: {
                            path: ["jobId"],
                            equals: jobId,
                        },
                    },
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
        }
    });
});
