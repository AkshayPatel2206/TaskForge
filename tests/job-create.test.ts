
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
});
