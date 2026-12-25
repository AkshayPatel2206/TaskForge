
import { describe, it, expect } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../src/app.js";
import prisma from "../src/lib/prisma.js";

describe("Job API - Creation", () => {
    it("should create a job for the authenticated user", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            // Create a test user
            const user = await prisma.user.create({
                data: {
                    email: `job-create-${Date.now()}@example.com`,
                    name: "Job Create Test User",
                },
            });

            userId = user.id;

            // Generate authentication token
            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            // Create a job through the API
            const response = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .send({
                    title: "Integration Test Job",
                    payload: {
                        task: "test",
                    },
                });

            expect(response.status).toBe(201);
            expect(response.body.success).toBe(true);
            expect(response.body.data.title).toBe("Integration Test Job");
            expect(response.body.data.userId).toBe(user.id);

            jobId = response.body.data.id;

            // Verify the job was saved in PostgreSQL
            const savedJob = await prisma.job.findUnique({
                where: { id: jobId },
            });

            expect(savedJob).not.toBeNull();
            expect(savedJob?.userId).toBe(user.id);
            expect(savedJob?.title).toBe("Integration Test Job");
        } finally {
            // Clean up the outbox event created by the route
            if (jobId) {
                await prisma.outboxEvent.deleteMany({
                    where: {
                        eventType: "JOB_CREATED",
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


    it("should return the existing job for a duplicate idempotency key", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `idempotency-${Date.now()}@example.com`,
                    name: "Idempotency Test User",
                },
            });

            userId = user.id;

            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            const firstResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .set("Idempotency-Key", "test-key-123")
                .send({
                    title: "First Job",
                    payload: { task: "test" },
                });

            expect(firstResponse.status).toBe(201);

            jobId = firstResponse.body.data.id;

            const secondResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .set("Idempotency-Key", "test-key-123")
                .send({
                    title: "First Job",
                    payload: { task: "test" },
                });

            expect(secondResponse.status).toBe(200);
            expect(secondResponse.body.data.id).toBe(jobId);

            const jobs = await prisma.job.findMany({
                where: {
                    userId,
                    idempotencyKey: "test-key-123",
                },
            });

            expect(jobs).toHaveLength(1);

        } finally {
            if (jobId) {
                await prisma.outboxEvent.deleteMany({
                    where: {
                        eventType: "JOB_CREATED",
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


    it("should create separate jobs for different idempotency keys", async () => {
        let userId: string | undefined;
        const jobIds: string[] = [];

        try {
            const user = await prisma.user.create({
                data: {
                    email: `different-keys-${Date.now()}@example.com`,
                    name: "Different Keys Test User",
                },
            });

            userId = user.id;

            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            const firstResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .set("Idempotency-Key", "key-1")
                .send({ title: "Job One" });

            const secondResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .set("Idempotency-Key", "key-2")
                .send({ title: "Job Two" });

            expect(firstResponse.status).toBe(201);
            expect(secondResponse.status).toBe(201);

            jobIds.push(
                firstResponse.body.data.id,
                secondResponse.body.data.id
            );

            expect(firstResponse.body.data.id)
                .not.toBe(secondResponse.body.data.id);

            const jobs = await prisma.job.findMany({
                where: {
                    userId,
                    idempotencyKey: {
                        in: ["key-1", "key-2"],
                    },
                },
            });

            expect(jobs).toHaveLength(2);

        } finally {
            if (jobIds.length > 0) {
                await prisma.outboxEvent.deleteMany({
                    where: {
                        eventType: "JOB_CREATED",
                        OR: jobIds.map((id) => ({
                            payload: {
                                path: ["jobId"],
                                equals: id,
                            },
                        })),
                    },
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


    it("should allow different users to use the same idempotency key", async () => {
        const userIds: string[] = [];
        const jobIds: string[] = [];

        try {
            const user1 = await prisma.user.create({
                data: {
                    email: `same-key-user1-${Date.now()}@example.com`,
                    name: "User One",
                },
            });

            const user2 = await prisma.user.create({
                data: {
                    email: `same-key-user2-${Date.now()}@example.com`,
                    name: "User Two",
                },
            });

            userIds.push(user1.id, user2.id);

            const token1 = jwt.sign(
                { sub: user1.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            const token2 = jwt.sign(
                { sub: user2.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            const firstResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token1}`)
                .set("Idempotency-Key", "shared-key")
                .send({ title: "User One Job" });

            const secondResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token2}`)
                .set("Idempotency-Key", "shared-key")
                .send({ title: "User Two Job" });

            expect(firstResponse.status).toBe(201);
            expect(secondResponse.status).toBe(201);

            jobIds.push(
                firstResponse.body.data.id,
                secondResponse.body.data.id
            );

            expect(firstResponse.body.data.id)
                .not.toBe(secondResponse.body.data.id);

            expect(firstResponse.body.data.userId).toBe(user1.id);
            expect(secondResponse.body.data.userId).toBe(user2.id);

        } finally {
            if (jobIds.length > 0) {
                await prisma.outboxEvent.deleteMany({
                    where: {
                        eventType: "JOB_CREATED",
                        OR: jobIds.map((id) => ({
                            payload: {
                                path: ["jobId"],
                                equals: id,
                            },
                        })),
                    },
                });

                await prisma.job.deleteMany({
                    where: { id: { in: jobIds } },
                });
            }

            if (userIds.length > 0) {
                await prisma.user.deleteMany({
                    where: { id: { in: userIds } },
                });
            }
        }
    });


    it("should prevent duplicate jobs from concurrent requests", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `concurrent-${Date.now()}@example.com`,
                    name: "Concurrent Test User",
                },
            });

            userId = user.id;

            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            const makeRequest = () =>
                request(app)
                    .post("/api/jobs")
                    .set("Authorization", `Bearer ${token}`)
                    .set("Idempotency-Key", "concurrent-key")
                    .send({ title: "Concurrent Job" });

            const [response1, response2] = await Promise.all([
                makeRequest(),
                makeRequest(),
            ]);

            const responses = [response1, response2];

            expect(responses.map(r => r.status).sort())
                .toEqual([200, 201]);

            const jobIds = responses.map(r => r.body.data.id);

            jobId = jobIds[0];

            expect(jobIds[0]).toBe(jobIds[1]);

            const jobs = await prisma.job.findMany({
                where: {
                    userId,
                    idempotencyKey: "concurrent-key",
                },
            });

            expect(jobs).toHaveLength(1);

            const events = await prisma.outboxEvent.findMany({
                where: {
                    eventType: "JOB_CREATED",
                    payload: {
                        path: ["jobId"],
                        equals: jobId,
                    },
                },
            });

            expect(events).toHaveLength(1);

        } finally {
            if (jobId) {
                await prisma.outboxEvent.deleteMany({
                    where: {
                        eventType: "JOB_CREATED",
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


    it("should return 409 when the same idempotency key is used with a different request", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `idempotency-mismatch-${Date.now()}@example.com`,
                    name: "Idempotency Mismatch Test User",
                },
            });

            userId = user.id;

            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            const firstResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .set("Idempotency-Key", "mismatch-test-key")
                .send({
                    title: "Generate PDF",
                    payload: { task: "pdf" },
                });

            expect(firstResponse.status).toBe(201);
            jobId = firstResponse.body.data.id;

            const secondResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .set("Idempotency-Key", "mismatch-test-key")
                .send({
                    title: "Send Email",
                    payload: { task: "email" },
                });

            expect(secondResponse.status).toBe(409);
            expect(secondResponse.body.success).toBe(false);

            const jobs = await prisma.job.findMany({
                where: { userId, idempotencyKey: "mismatch-test-key" },
            });

            expect(jobs).toHaveLength(1);
        } finally {
            if (jobId) {
                await prisma.outboxEvent.deleteMany({
                    where: {
                        eventType: "JOB_CREATED",
                        payload: { path: ["jobId"], equals: jobId },
                    },
                });

                await prisma.job.deleteMany({ where: { id: jobId } });
            }

            if (userId) {
                await prisma.user.deleteMany({ where: { id: userId } });
            }
        }
    });

    // Helper: create an authenticated test user
    async function createPriorityTestUser(label: string) {
        const user = await prisma.user.create({
            data: {
                email: `priority-${label}-${Date.now()}@example.com`,
                name: "Priority Test User",
            },
        });

        const token = jwt.sign(
            { sub: user.id },
            process.env.JWT_SECRET!,
            { expiresIn: "1h" }
        );

        return { user, token };
    }

    // Helper: clean up jobs, outbox events, and user
    async function cleanupPriorityTestUser(userId: string) {
        const jobs = await prisma.job.findMany({
            where: { userId },
            select: { id: true },
        });

        const jobIds = jobs.map((job) => job.id);

        if (jobIds.length > 0) {
            await prisma.outboxEvent.deleteMany({
                where: {
                    eventType: "JOB_CREATED",
                    OR: jobIds.map((id) => ({
                        payload: {
                            path: ["jobId"],
                            equals: id,
                        },
                    })),
                },
            });

            await prisma.job.deleteMany({
                where: { id: { in: jobIds } },
            });
        }

        await prisma.user.deleteMany({
            where: { id: userId },
        });
    }

    // TEST 1: HIGH priority
    it("should create a job with HIGH priority", async () => {
        const { user, token } = await createPriorityTestUser("high");

        try {
            const response = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .send({
                    title: "High Priority Job",
                    priority: "HIGH",
                });

            expect(response.status).toBe(201);
            expect(response.body.data.priority).toBe("HIGH");

            const savedJob = await prisma.job.findUnique({
                where: { id: response.body.data.id },
            });

            expect(savedJob?.priority).toBe("HIGH");
        } finally {
            await cleanupPriorityTestUser(user.id);
        }
    });

    // TEST 2: LOW priority
    it("should create a job with LOW priority", async () => {
        const { user, token } = await createPriorityTestUser("low");

        try {
            const response = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .send({
                    title: "Low Priority Job",
                    priority: "LOW",
                });

            expect(response.status).toBe(201);
            expect(response.body.data.priority).toBe("LOW");

            const savedJob = await prisma.job.findUnique({
                where: { id: response.body.data.id },
            });

            expect(savedJob?.priority).toBe("LOW");
        } finally {
            await cleanupPriorityTestUser(user.id);
        }
    });

    // TEST 3: Default NORMAL priority
    it("should assign NORMAL priority when priority is not provided", async () => {
        const { user, token } = await createPriorityTestUser("default");

        try {
            const response = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .send({
                    title: "Default Priority Job",
                });

            expect(response.status).toBe(201);
            expect(response.body.data.priority).toBe("NORMAL");

            const savedJob = await prisma.job.findUnique({
                where: { id: response.body.data.id },
            });

            expect(savedJob?.priority).toBe("NORMAL");
        } finally {
            await cleanupPriorityTestUser(user.id);
        }
    });

    // TEST 4: Invalid priority
    it("should reject an invalid priority", async () => {
        const { user, token } = await createPriorityTestUser("invalid");

        try {
            const response = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .send({
                    title: "Invalid Priority Job",
                    priority: "URGENT",
                });

            expect(response.status).toBe(400);

            const jobs = await prisma.job.findMany({
                where: { userId: user.id },
            });

            expect(jobs).toHaveLength(0);
        } finally {
            await cleanupPriorityTestUser(user.id);
        }
    });

    // TEST 5: Idempotency key with different priority
    it("should return 409 when the same idempotency key is used with a different priority", async () => {
        const { user, token } = await createPriorityTestUser("idempotency");

        try {
            const firstResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .set("Idempotency-Key", "priority-mismatch-key")
                .send({
                    title: "Priority Idempotency Job",
                    priority: "HIGH",
                });

            expect(firstResponse.status).toBe(201);

            const secondResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .set("Idempotency-Key", "priority-mismatch-key")
                .send({
                    title: "Priority Idempotency Job",
                    priority: "LOW",
                });

            expect(secondResponse.status).toBe(409);

            const jobs = await prisma.job.findMany({
                where: {
                    userId: user.id,
                    idempotencyKey: "priority-mismatch-key",
                },
            });

            expect(jobs).toHaveLength(1);
            expect(jobs[0].priority).toBe("HIGH");
        } finally {
            await cleanupPriorityTestUser(user.id);
        }
    });

    it("should return 409 when the same idempotency key is reused with a different delay", async () => {
        const user = await prisma.user.create({
            data: {
                email: `idempotency-delay-${Date.now()}@example.com`,
                name: "Idempotency Delay Test User",
            },
        });

        const token = jwt.sign(
            { sub: user.id },
            process.env.JWT_SECRET!,
            { expiresIn: "1h" }
        );

        const idempotencyKey = `delay-test-${Date.now()}`;

        try {
            const firstResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .set("Idempotency-Key", idempotencyKey)
                .send({
                    title: "Scheduled Report",
                    payload: { task: "report" },
                    priority: "NORMAL",
                    delaySeconds: 60,
                });

            expect(firstResponse.status).toBe(201);

            const secondResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .set("Idempotency-Key", idempotencyKey)
                .send({
                    title: "Scheduled Report",
                    payload: { task: "report" },
                    priority: "NORMAL",
                    delaySeconds: 120,
                });

            expect(secondResponse.status).toBe(409);

            const jobs = await prisma.job.findMany({
                where: {
                    userId: user.id,
                    idempotencyKey,
                },
            });

            expect(jobs).toHaveLength(1);

            expect(jobs[0].scheduledAt).not.toBeNull();

            const events = await prisma.outboxEvent.findMany({
                where: {
                    eventType: "JOB_CREATED",
                    payload: {
                        path: ["jobId"],
                        equals: jobs[0].id,
                    },
                },
            });

            expect(events).toHaveLength(1);

        } finally {
            await prisma.outboxEvent.deleteMany({
                where: {
                    eventType: "JOB_CREATED",
                    payload: {
                        path: ["jobId"],
                        equals: (
                            await prisma.job.findFirst({
                                where: {
                                    userId: user.id,
                                    idempotencyKey,
                                },
                                select: { id: true },
                            })
                        )?.id,
                    },
                },
            });

            await prisma.job.deleteMany({
                where: { userId: user.id },
            });

            await prisma.user.deleteMany({
                where: { id: user.id },
            });
        }
    });

    it("should reject blank or oversized Idempotency-Key headers", async () => {
        const user = await prisma.user.create({
            data: {
                email: `invalid-idempotency-${Date.now()}@example.com`,
                name: "Invalid Idempotency Key User",
            },
        });

        const token = jwt.sign(
            { sub: user.id },
            process.env.JWT_SECRET!,
            { expiresIn: "1h" }
        );

        try {
            const blankKeyResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .set("Idempotency-Key", "   ")
                .send({ title: "Blank Key Job" });

            expect(blankKeyResponse.status).toBe(400);

            const longKeyResponse = await request(app)
                .post("/api/jobs")
                .set("Authorization", `Bearer ${token}`)
                .set("Idempotency-Key", "a".repeat(256))
                .send({ title: "Oversized Key Job" });

            expect(longKeyResponse.status).toBe(400);

            const jobs = await prisma.job.findMany({
                where: { userId: user.id },
            });

            expect(jobs).toHaveLength(0);
        } finally {
            await prisma.job.deleteMany({
                where: { userId: user.id },
            });

            await prisma.user.deleteMany({
                where: { id: user.id },
            });
        }
    });






});
