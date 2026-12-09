import {
    describe,
    it,
    expect,
    afterAll,
    vi,
} from "vitest";

import prisma from "../src/lib/prisma.js";
import { jobQueue } from "../src/lib/queue.js";
import {
    publishPendingEvents,
    recoverStaleEvents,
    heartbeatRedis,
    heartbeatTimer,
} from "../src/workers/outbox-publisher.js";

describe("Outbox Publisher - Publishing", () => {
    it("should publish a JOB_CREATED event to BullMQ", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;
        let eventId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `outbox-test-${Date.now()}@example.com`,
                    name: "Outbox Test User",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    title: "Outbox Publisher Test",
                    payload: { task: "test" },
                    userId: user.id,
                },
            });

            jobId = job.id;

            const event = await prisma.outboxEvent.create({
                data: {
                    eventType: "JOB_CREATED",
                    payload: {
                        jobId: job.id,
                        correlationId: "outbox-test-correlation",
                    },
                },
            });

            eventId = event.id;

            await publishPendingEvents();

            const updatedEvent =
                await prisma.outboxEvent.findUnique({
                    where: { id: event.id },
                });

            expect(updatedEvent?.status).toBe("PUBLISHED");
            expect(updatedEvent?.publishedAt).not.toBeNull();
            expect(updatedEvent?.claimedAt).toBeNull();

            const queueJob = await jobQueue.getJob(job.id);

            expect(queueJob).toBeDefined();
            expect(queueJob?.data).toEqual({
                jobId: job.id,
                correlationId: "outbox-test-correlation",
            });
        } finally {
            if (jobId) {
                await jobQueue.remove(jobId).catch(() => { });

                await prisma.jobAttempt.deleteMany({
                    where: { jobId },
                });

                await prisma.job.deleteMany({
                    where: { id: jobId },
                });
            }

            if (eventId) {
                await prisma.outboxEvent.deleteMany({
                    where: { id: eventId },
                });
            }

            if (userId) {
                await prisma.user.deleteMany({
                    where: { id: userId },
                });
            }
        }
    });


    it("should return the outbox event to PENDING when publishing fails", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;
        let eventId: string | undefined;

        const addSpy = vi
            .spyOn(jobQueue, "add")
            .mockRejectedValue(new Error("Redis publish failed"));

        try {
            const user = await prisma.user.create({
                data: {
                    email: `outbox-fail-${Date.now()}@example.com`,
                    name: "Outbox Failure Test User",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    title: "Outbox Failure Test",
                    payload: { task: "test" },
                    userId: user.id,
                },
            });

            jobId = job.id;

            const event = await prisma.outboxEvent.create({
                data: {
                    eventType: "JOB_CREATED",
                    payload: {
                        jobId: job.id,
                        correlationId: "outbox-failure-test",
                    },
                },
            });

            eventId = event.id;

            await publishPendingEvents();

            const updatedEvent =
                await prisma.outboxEvent.findUnique({
                    where: { id: event.id },
                });

            expect(addSpy).toHaveBeenCalled();
            expect(updatedEvent?.status).toBe("PENDING");
            expect(updatedEvent?.retryCount).toBe(1);
            expect(updatedEvent?.lastError).toBe("Redis publish failed");
            expect(updatedEvent?.claimedAt).toBeNull();
        } finally {
            addSpy.mockRestore();

            if (jobId) {
                await jobQueue.remove(jobId).catch(() => { });

                await prisma.jobAttempt.deleteMany({
                    where: { jobId },
                });

                await prisma.job.deleteMany({
                    where: { id: jobId },
                });
            }

            if (eventId) {
                await prisma.outboxEvent.deleteMany({
                    where: { id: eventId },
                });
            }

            if (userId) {
                await prisma.user.deleteMany({
                    where: { id: userId },
                });
            }
        }
    });


    it("should mark the event FAILED after max retries", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;
        let eventId: string | undefined;

        const addSpy = vi
            .spyOn(jobQueue, "add")
            .mockRejectedValue(new Error("Final publish failure"));

        try {
            const user = await prisma.user.create({
                data: {
                    email: `outbox-max-retry-${Date.now()}@example.com`,
                    name: "Outbox Max Retry Test",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    title: "Outbox Max Retry Test",
                    payload: { task: "test" },
                    userId: user.id,
                },
            });

            jobId = job.id;

            const event = await prisma.outboxEvent.create({
                data: {
                    eventType: "JOB_CREATED",
                    payload: {
                        jobId: job.id,
                        correlationId: "outbox-max-retry-test",
                    },
                    retryCount: 4,
                },
            });

            eventId = event.id;

            await publishPendingEvents();

            const updatedEvent =
                await prisma.outboxEvent.findUnique({
                    where: { id: event.id },
                });

            expect(addSpy).toHaveBeenCalled();
            expect(updatedEvent?.status).toBe("FAILED");
            expect(updatedEvent?.retryCount).toBe(5);
            expect(updatedEvent?.lastError).toBe("Final publish failure");
            expect(updatedEvent?.claimedAt).toBeNull();
        } finally {
            addSpy.mockRestore();

            if (jobId) {
                await jobQueue.remove(jobId).catch(() => { });
                await prisma.jobAttempt.deleteMany({
                    where: { jobId },
                });
                await prisma.job.deleteMany({
                    where: { id: jobId },
                });
            }

            if (eventId) {
                await prisma.outboxEvent.deleteMany({
                    where: { id: eventId },
                });
            }

            if (userId) {
                await prisma.user.deleteMany({
                    where: { id: userId },
                });
            }
        }
    });


    it("should recover a stale PROCESSING event back to PENDING", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;
        let eventId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `outbox-stale-${Date.now()}@example.com`,
                    name: "Outbox Stale Test User",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    title: "Stale Outbox Test",
                    payload: { task: "test" },
                    userId: user.id,
                },
            });

            jobId = job.id;

            const event = await prisma.outboxEvent.create({
                data: {
                    eventType: "JOB_CREATED",
                    payload: {
                        jobId: job.id,
                        correlationId: "outbox-stale-test",
                    },
                    status: "PROCESSING",
                    claimedAt: new Date(Date.now() - 120_000),
                    retryCount: 0,
                },
            });

            eventId = event.id;

            await recoverStaleEvents();

            const updatedEvent =
                await prisma.outboxEvent.findUnique({
                    where: { id: event.id },
                });

            expect(updatedEvent?.status).toBe("PENDING");
            expect(updatedEvent?.retryCount).toBe(1);
            expect(updatedEvent?.claimedAt).toBeNull();
            expect(updatedEvent?.lastError).toBe(
                "Publisher timed out. Event moved back to PENDING."
            );
        } finally {
            if (eventId) {
                await prisma.outboxEvent.deleteMany({
                    where: { id: eventId },
                });
            }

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
        }
    });


    it("should mark a stale event FAILED when max retries are reached", async () => {
        let eventId: string | undefined;

        try {
            const event = await prisma.outboxEvent.create({
                data: {
                    eventType: "JOB_CREATED",
                    payload: {
                        jobId: "stale-max-retry-test",
                    },
                    status: "PROCESSING",
                    claimedAt: new Date(Date.now() - 120_000),
                    retryCount: 4,
                },
            });

            eventId = event.id;

            await recoverStaleEvents();

            const updatedEvent =
                await prisma.outboxEvent.findUnique({
                    where: { id: event.id },
                });

            expect(updatedEvent?.status).toBe("FAILED");
            expect(updatedEvent?.retryCount).toBe(5);
            expect(updatedEvent?.claimedAt).toBeNull();
            expect(updatedEvent?.lastError).toBe(
                "Publisher timed out and exceeded max retries."
            );
        } finally {
            if (eventId) {
                await prisma.outboxEvent.deleteMany({
                    where: { id: eventId },
                });
            }
        }
    });




});

afterAll(async () => {
    clearInterval(heartbeatTimer);
    await heartbeatRedis.del("taskforge:health:outbox-publisher");
    await heartbeatRedis.quit();
});
