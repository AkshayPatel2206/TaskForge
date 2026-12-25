import {
    describe,
    it,
    expect,
    afterAll,
    vi,
} from "vitest";

import prisma from "../src/lib/prisma.js";
import { jobQueue, deadLetterQueue } from "../src/lib/queue.js";
import {
    publishPendingEvents,
    recoverStaleEvents,
    recoverStuckJobs,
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


    it("should recover a stale RUNNING job and create a retry event", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `stuck-job-${Date.now()}@example.com`,
                    name: "Stuck Job Test User",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    title: "Stuck Job Recovery Test",
                    payload: { task: "test" },
                    userId: user.id,
                    status: "RUNNING",
                    updatedAt: new Date(Date.now() - 120_000),
                },
            });

            jobId = job.id;

            await prisma.jobAttempt.create({
                data: {
                    jobId: job.id,
                    attemptNumber: 1,
                    status: "RUNNING",
                    startedAt: new Date(Date.now() - 120_000),
                },
            });

            const recoveredCount = await recoverStuckJobs();

            expect(recoveredCount).toBe(1);

            const updatedJob = await prisma.job.findUnique({
                where: { id: job.id },
            });

            expect(updatedJob?.status).toBe("PENDING");

            const attempt = await prisma.jobAttempt.findFirst({
                where: { jobId: job.id },
            });

            expect(attempt?.status).toBe("FAILED");
            expect(attempt?.errorMessage).toBe(
                "Job recovered after worker timeout."
            );
            expect(attempt?.finishedAt).not.toBeNull();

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
            expect(retryEvent?.status).toBe("PENDING");
        } finally {
            if (jobId) {
                await prisma.outboxEvent.deleteMany({
                    where: {
                        eventType: "JOB_RETRIED",
                        payload: {
                            path: ["jobId"],
                            equals: jobId,
                        },
                    },
                });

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

    it("should not recover a recently RUNNING job", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `recent-job-${Date.now()}@example.com`,
                    name: "Recent Job Test User",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    title: "Recent Running Job Test",
                    payload: { task: "test" },
                    userId: user.id,
                    status: "RUNNING",
                },
            });

            jobId = job.id;

            await prisma.jobAttempt.create({
                data: {
                    jobId: job.id,
                    attemptNumber: 1,
                    status: "RUNNING",
                    startedAt: new Date(),
                },
            });

            const recoveredCount = await recoverStuckJobs();

            expect(recoveredCount).toBe(0);

            const updatedJob = await prisma.job.findUnique({
                where: { id: job.id },
            });

            expect(updatedJob?.status).toBe("RUNNING");

            const attempt = await prisma.jobAttempt.findFirst({
                where: { jobId: job.id },
            });

            expect(attempt?.status).toBe("RUNNING");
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
        }
    });

    it("should mark a job FAILED and send it to DLQ after max crash recoveries", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        let deadLetterJobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `max-recovery-${Date.now()}@example.com`,
                    name: "Max Recovery Test User",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    title: "Max Recovery Test",
                    payload: { task: "test" },
                    userId: user.id,
                    status: "RUNNING",
                    recoveryCount: 3,
                    updatedAt: new Date(Date.now() - 120_000),
                },
            });

            jobId = job.id;

            await prisma.jobAttempt.create({
                data: {
                    jobId: job.id,
                    attemptNumber: 1,
                    status: "RUNNING",
                    startedAt: new Date(Date.now() - 120_000),
                },
            });

            await recoverStuckJobs();

            const updatedJob = await prisma.job.findUnique({
                where: { id: job.id },
            });

            expect(updatedJob?.status).toBe("FAILED");
            expect(updatedJob?.recoveryCount).toBe(3);
            expect(updatedJob?.deadLetteredAt).not.toBeNull();
            expect(updatedJob?.deadLetterError).toBeNull();

            const attempt = await prisma.jobAttempt.findFirst({
                where: { jobId: job.id },
            });

            expect(attempt?.status).toBe("FAILED");
            expect(attempt?.errorMessage).toBe(
                "Job exceeded maximum crash recoveries."
            );
            expect(attempt?.finishedAt).not.toBeNull();

            deadLetterJobId = `${job.id}-dead-letter-1`;

            const dlqJob = await deadLetterQueue.getJob(deadLetterJobId);

            expect(dlqJob).toBeDefined();
            expect(dlqJob?.data.jobId).toBe(job.id);
            expect(dlqJob?.data.errorMessage).toBe(
                "Job exceeded maximum crash recoveries."
            );
        } finally {
            if (deadLetterJobId) {
                await deadLetterQueue.remove(deadLetterJobId).catch(() => { });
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

    it.each([
        { priority: "HIGH", bullPriority: 1 },
        { priority: "NORMAL", bullPriority: 5 },
        { priority: "LOW", bullPriority: 10 },
    ] as const)(
        "should publish $priority jobs with BullMQ priority $bullPriority",
        async ({ priority, bullPriority }) => {
            let userId: string | undefined;
            let jobId: string | undefined;
            let eventId: string | undefined;

            try {
                const user = await prisma.user.create({
                    data: {
                        email: `priority-outbox-${priority}-${Date.now()}@example.com`,
                        name: "Priority Outbox Test User",
                    },
                });

                userId = user.id;

                const job = await prisma.job.create({
                    data: {
                        title: `${priority} Priority Test`,
                        payload: { task: "priority-test" },
                        userId: user.id,
                        priority,
                    },
                });

                jobId = job.id;

                const event = await prisma.outboxEvent.create({
                    data: {
                        eventType: "JOB_CREATED",
                        payload: {
                            jobId: job.id,
                            correlationId: `priority-${priority}-test`,
                        },
                    },
                });

                eventId = event.id;

                await publishPendingEvents();

                const queueJob = await jobQueue.getJob(job.id);

                expect(queueJob).toBeDefined();
                expect(queueJob?.opts.priority).toBe(bullPriority);

                const updatedEvent = await prisma.outboxEvent.findUnique({
                    where: { id: event.id },
                });

                expect(updatedEvent?.status).toBe("PUBLISHED");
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
        }
    );
    it("should publish delayed jobs with the correct delay", async () => {
        const user = await prisma.user.create({
            data: {
                email: `delayed-job-${Date.now()}@example.com`,
                name: "Delayed Job Test User",
            },
        });

        const scheduledAt = new Date(Date.now() + 60_000);

        const job = await prisma.job.create({
            data: {
                title: "Delayed Job Test",
                userId: user.id,
                scheduledAt,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                eventType: "JOB_CREATED",
                payload: {
                    jobId: job.id,
                    correlationId: "delayed-job-test",
                },
            },
        });

        try {
            await publishPendingEvents();

            const queueJob = await jobQueue.getJob(job.id);

            expect(queueJob).toBeDefined();
            expect(queueJob?.opts.delay).toBeGreaterThan(0);
            expect(queueJob?.opts.delay).toBeLessThanOrEqual(60_000);

            const updatedEvent = await prisma.outboxEvent.findUnique({
                where: { id: event.id },
            });

            expect(updatedEvent?.status).toBe("PUBLISHED");
        } finally {
            await jobQueue.remove(job.id).catch(() => { });
            await prisma.outboxEvent.deleteMany({ where: { id: event.id } });
            await prisma.job.deleteMany({ where: { id: job.id } });
            await prisma.user.deleteMany({ where: { id: user.id } });
        }
    });

    it.each([
        { name: "immediate", delaySeconds: 0 },
        { name: "10 seconds", delaySeconds: 10 },
        { name: "1 hour", delaySeconds: 3600 },
    ])(
        "should publish jobs scheduled for $name",
        async ({ delaySeconds }) => {
            let userId: string | undefined;
            let jobId: string | undefined;
            let eventId: string | undefined;

            try {
                const user = await prisma.user.create({
                    data: {
                        email: `schedule-${delaySeconds}-${Date.now()}@example.com`,
                        name: "Scheduled Job Test User",
                    },
                });

                userId = user.id;

                const scheduledAt = delaySeconds > 0
                    ? new Date(Date.now() + delaySeconds * 1000)
                    : null;

                const job = await prisma.job.create({
                    data: {
                        title: `Scheduled Job ${delaySeconds}`,
                        userId: user.id,
                        scheduledAt,
                    },
                });

                jobId = job.id;

                const event = await prisma.outboxEvent.create({
                    data: {
                        eventType: "JOB_CREATED",
                        payload: {
                            jobId: job.id,
                            correlationId: `schedule-${delaySeconds}`,
                        },
                    },
                });

                eventId = event.id;

                await publishPendingEvents();

                const queueJob = await jobQueue.getJob(job.id);

                expect(queueJob).toBeDefined();

                if (delaySeconds === 0) {
                    expect(queueJob?.opts.delay).toBe(0);
                } else {
                    expect(queueJob?.opts.delay).toBeGreaterThan(
                        delaySeconds * 1000 - 5000
                    );

                    expect(queueJob?.opts.delay).toBeLessThanOrEqual(
                        delaySeconds * 1000
                    );
                }

                const updatedEvent = await prisma.outboxEvent.findUnique({
                    where: { id: event.id },
                });

                expect(updatedEvent?.status).toBe("PUBLISHED");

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
        }
    );
    it("should allow the third crash recovery and increment recoveryCount to 3", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `third-recovery-${Date.now()}@example.com`,
                    name: "Third Recovery Test",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    title: "Third Recovery Test",
                    userId: user.id,
                    status: "RUNNING",
                    recoveryCount: 2,
                    updatedAt: new Date(Date.now() - 120_000),
                },
            });

            jobId = job.id;

            await prisma.jobAttempt.create({
                data: {
                    jobId: job.id,
                    attemptNumber: 3,
                    status: "RUNNING",
                    startedAt: new Date(Date.now() - 120_000),
                },
            });

            const recoveredCount = await recoverStuckJobs();

            expect(recoveredCount).toBe(1);

            const updatedJob = await prisma.job.findUnique({
                where: { id: job.id },
            });

            expect(updatedJob?.status).toBe("PENDING");
            expect(updatedJob?.recoveryCount).toBe(3);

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
        } finally {
            if (jobId) {
                await prisma.outboxEvent.deleteMany({
                    where: {
                        eventType: "JOB_RETRIED",
                        payload: {
                            path: ["jobId"],
                            equals: jobId,
                        },
                    },
                });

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

    it("should record deadLetterError when DLQ delivery fails", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        const addSpy = vi
            .spyOn(deadLetterQueue, "add")
            .mockRejectedValue(new Error("DLQ Redis unavailable"));

        try {
            const user = await prisma.user.create({
                data: {
                    email: `dlq-failure-${Date.now()}@example.com`,
                    name: "DLQ Failure Test",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    title: "DLQ Failure Test",
                    userId: user.id,
                    status: "RUNNING",
                    recoveryCount: 3,
                    updatedAt: new Date(Date.now() - 120_000),
                },
            });

            jobId = job.id;

            await prisma.jobAttempt.create({
                data: {
                    jobId: job.id,
                    attemptNumber: 3,
                    status: "RUNNING",
                    startedAt: new Date(Date.now() - 120_000),
                },
            });

            await recoverStuckJobs();

            const updatedJob = await prisma.job.findUnique({
                where: { id: job.id },
            });

            expect(updatedJob?.status).toBe("FAILED");
            expect(updatedJob?.deadLetteredAt).toBeNull();
            expect(updatedJob?.deadLetterError).toBe("DLQ Redis unavailable");

            expect(addSpy).toHaveBeenCalled();
        } finally {
            addSpy.mockRestore();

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

    it("should not recover a recently PROCESSING outbox event", async () => {
        let eventId: string | undefined;

        try {
            const event = await prisma.outboxEvent.create({
                data: {
                    eventType: "JOB_CREATED",
                    payload: {
                        jobId: "recent-processing-test",
                    },
                    status: "PROCESSING",
                    claimedAt: new Date(),
                    retryCount: 0,
                },
            });

            eventId = event.id;

            await recoverStaleEvents();

            const updatedEvent = await prisma.outboxEvent.findUnique({
                where: { id: event.id },
            });

            expect(updatedEvent?.status).toBe("PROCESSING");
            expect(updatedEvent?.retryCount).toBe(0);
            expect(updatedEvent?.claimedAt).not.toBeNull();
        } finally {
            if (eventId) {
                await prisma.outboxEvent.deleteMany({
                    where: { id: eventId },
                });
            }
        }
    });

    it("should skip publishing when the job was deleted", async () => {
        let eventId: string | undefined;
        const missingJobId = `deleted-job-${Date.now()}`;

        try {
            const event = await prisma.outboxEvent.create({
                data: {
                    eventType: "JOB_CREATED",
                    payload: {
                        jobId: missingJobId,
                        correlationId: "deleted-job-test",
                    },
                },
            });

            eventId = event.id;

            await publishPendingEvents();

            const updatedEvent = await prisma.outboxEvent.findUnique({
                where: { id: event.id },
            });

            expect(updatedEvent?.status).toBe("SKIPPED");
            expect(updatedEvent?.retryCount).toBe(0);
            expect(updatedEvent?.claimedAt).toBeNull();

            const queueJob = await jobQueue.getJob(missingJobId);
            expect(queueJob).toBeUndefined();
        } finally {
            await jobQueue.remove(missingJobId).catch(() => { });

            if (eventId) {
                await prisma.outboxEvent.deleteMany({
                    where: { id: eventId },
                });
            }
        }
    });

    it("should skip publishing when the job is already CANCELLED", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;
        let eventId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `cancelled-outbox-${Date.now()}@example.com`,
                    name: "Cancelled Outbox Test User",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    title: "Cancelled Before Publish Job",
                    userId: user.id,
                    status: "CANCELLED",
                },
            });

            jobId = job.id;

            const event = await prisma.outboxEvent.create({
                data: {
                    eventType: "JOB_CREATED",
                    payload: {
                        jobId: job.id,
                        correlationId: "cancelled-outbox-test",
                    },
                },
            });

            eventId = event.id;

            await publishPendingEvents();

            const updatedEvent = await prisma.outboxEvent.findUnique({
                where: { id: event.id },
            });

            expect(updatedEvent?.status).toBe("SKIPPED");
            expect(updatedEvent?.retryCount).toBe(0);
            expect(updatedEvent?.claimedAt).toBeNull();

            const queueJob = await jobQueue.getJob(job.id);
            expect(queueJob).toBeUndefined();
        } finally {
            if (jobId) {
                await jobQueue.remove(jobId).catch(() => { });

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







});

afterAll(async () => {
    clearInterval(heartbeatTimer);
    await heartbeatRedis.del("taskforge:health:outbox-publisher");
    await heartbeatRedis.quit();
});
