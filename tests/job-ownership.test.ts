
import { describe, it, expect } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../src/app.js";
import prisma from "../src/lib/prisma.js";

describe("Job ownership authorization", () => {
    it("should allow the owner to access a job but deny another user", async () => {
        let userAId: string | undefined;
        let userBId: string | undefined;
        let jobId: string | undefined;
        let failedJobId: string | undefined;

        try {
            // Create two test users
            const userA = await prisma.user.create({
                data: {
                    email: `owner-${Date.now()}@example.com`,
                    name: "Job Owner",
                },
            });
            userAId = userA.id;

            const userB = await prisma.user.create({
                data: {
                    email: `other-${Date.now()}@example.com`,
                    name: "Other User",
                },
            });
            userBId = userB.id;

            // Create a job owned by User A
            const job = await prisma.job.create({
                data: {
                    userId: userA.id,
                    title: "Ownership Test Job",
                },
            });
            jobId = job.id;

            const failedJob = await prisma.job.create({
                data: {
                    userId: userA.id,
                    title: "Failed Ownership Test Job",
                    status: "FAILED",
                },
            });

            failedJobId = failedJob.id;

            // Generate valid JWTs for both users
            const secret = process.env.JWT_SECRET!;

            const tokenA = jwt.sign(
                { sub: userA.id },
                secret,
                { expiresIn: "1h" }
            );

            const tokenB = jwt.sign(
                { sub: userB.id },
                secret,
                { expiresIn: "1h" }
            );

            // User A should access their own job
            const ownerResponse = await request(app)
                .get(`/api/jobs/${job.id}`)
                .set("Authorization", `Bearer ${tokenA}`);

            expect(ownerResponse.status).toBe(200);
            expect(ownerResponse.body.data.id).toBe(job.id);

            // User B should not access User A's job
            const otherResponse = await request(app)
                .get(`/api/jobs/${job.id}`)
                .set("Authorization", `Bearer ${tokenB}`);

            expect(otherResponse.status).toBe(404);
            expect(otherResponse.body.message).toBe("Job not found");

            // User B cannot delete User A's job
            const deleteResponse = await request(app)
                .delete(`/api/jobs/${job.id}`)
                .set("Authorization", `Bearer ${tokenB}`);

            expect(deleteResponse.status).toBe(404);

            // User B cannot cancel User A's job
            const cancelResponse = await request(app)
                .post(`/api/jobs/${job.id}/cancel`)
                .set("Authorization", `Bearer ${tokenB}`);

            expect(cancelResponse.status).toBe(404);

            // Confirm the job still exists and is pending
            const unchangedJob = await prisma.job.findUnique({
                where: { id: job.id },
            });

            expect(unchangedJob).not.toBeNull();
            expect(unchangedJob?.status).toBe("PENDING");

            // User B cannot retry User A's failed job
            const retryResponse = await request(app)
                .post(`/api/jobs/${failedJob.id}/retry`)
                .set("Authorization", `Bearer ${tokenB}`);

            expect(retryResponse.status).toBe(404);

            // Confirm the failed job was not changed
            const unchangedFailedJob = await prisma.job.findUnique({
                where: { id: failedJob.id },
            });

            expect(unchangedFailedJob?.status).toBe("FAILED");
        } finally {
            // Clean up only records created by this test
            if (jobId) {
                await prisma.job.deleteMany({
                    where: { id: jobId },
                });
            }

            const userIds = [userAId, userBId].filter(
                (id): id is string => id !== undefined
            );

            if (userIds.length > 0) {
                await prisma.user.deleteMany({
                    where: { id: { in: userIds } },
                });
            }

            if (failedJobId) {
                await prisma.job.deleteMany({
                    where: { id: failedJobId },
                });
            }
        }
    });
});
