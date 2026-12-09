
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
    it("should only return jobs belonging to the authenticated user", async () => {
        let userAId: string | undefined;
        let userBId: string | undefined;
        let jobId: string | undefined;

        try {
            const userA = await prisma.user.create({
                data: {
                    email: `list-owner-${Date.now()}@example.com`,
                    name: "List Owner",
                },
            });
            userAId = userA.id;

            const userB = await prisma.user.create({
                data: {
                    email: `list-other-${Date.now()}@example.com`,
                    name: "List Other User",
                },
            });
            userBId = userB.id;

            const job = await prisma.job.create({
                data: {
                    userId: userA.id,
                    title: "User A List Test Job",
                },
            });
            jobId = job.id;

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

            const ownerResponse = await request(app)
                .get("/api/jobs")
                .set("Authorization", `Bearer ${tokenA}`);

            expect(ownerResponse.status).toBe(200);

            const ownerJobs = ownerResponse.body.data;
            expect(ownerJobs.some((item: { id: string }) => item.id === job.id))
                .toBe(true);

            const otherResponse = await request(app)
                .get("/api/jobs")
                .set("Authorization", `Bearer ${tokenB}`);

            expect(otherResponse.status).toBe(200);

            const otherJobs = otherResponse.body.data;
            expect(otherJobs.some((item: { id: string }) => item.id === job.id))
                .toBe(false);
        } finally {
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
        }
    });

    it("should filter jobs by status", async () => {
        let userId: string | undefined;
        const jobIds: string[] = [];

        try {
            const user = await prisma.user.create({
                data: {
                    email: `status-filter-${Date.now()}@example.com`,
                    name: "Status Filter User",
                },
            });

            userId = user.id;

            const pendingJob = await prisma.job.create({
                data: {
                    userId: user.id,
                    title: "Pending Filter Test Job",
                    status: "PENDING",
                },
            });

            jobIds.push(pendingJob.id);

            const failedJob = await prisma.job.create({
                data: {
                    userId: user.id,
                    title: "Failed Filter Test Job",
                    status: "FAILED",
                },
            });

            jobIds.push(failedJob.id);

            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            const response = await request(app)
                .get("/api/jobs?status=FAILED")
                .set("Authorization", `Bearer ${token}`);

            expect(response.status).toBe(200);
            expect(response.body.success).toBe(true);

            const jobs = response.body.data;

            expect(jobs.some((job: { id: string }) =>
                job.id === failedJob.id
            )).toBe(true);

            expect(jobs.some((job: { id: string }) =>
                job.id === pendingJob.id
            )).toBe(false);

            expect(response.body.pagination.totalJobs).toBe(1);
        } finally {
            if (jobIds.length > 0) {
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


    it("should paginate the user's jobs correctly", async () => {
        let userId: string | undefined;
        const jobIds: string[] = [];

        try {
            const user = await prisma.user.create({
                data: {
                    email: `pagination-${Date.now()}@example.com`,
                    name: "Pagination Test User",
                },
            });

            userId = user.id;

            // Create two jobs for this user
            for (let i = 1; i <= 2; i++) {
                const job = await prisma.job.create({
                    data: {
                        userId: user.id,
                        title: `Pagination Test Job ${i}`,
                    },
                });

                jobIds.push(job.id);
            }

            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            const page1 = await request(app)
                .get("/api/jobs?page=1&limit=1")
                .set("Authorization", `Bearer ${token}`);

            expect(page1.status).toBe(200);
            expect(page1.body.data).toHaveLength(1);
            expect(page1.body.pagination.page).toBe(1);
            expect(page1.body.pagination.limit).toBe(1);
            expect(page1.body.pagination.totalJobs).toBe(2);
            expect(page1.body.pagination.totalPages).toBe(2);

            const page2 = await request(app)
                .get("/api/jobs?page=2&limit=1")
                .set("Authorization", `Bearer ${token}`);

            expect(page2.status).toBe(200);
            expect(page2.body.data).toHaveLength(1);
            expect(page2.body.pagination.page).toBe(2);

            // Page 1 and page 2 should contain different jobs
            expect(page1.body.data[0].id).not.toBe(
                page2.body.data[0].id
            );
        } finally {
            if (jobIds.length > 0) {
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


    it("should reject invalid job list query parameters", async () => {
        let userId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `invalid-query-${Date.now()}@example.com`,
                    name: "Invalid Query Test User",
                },
            });

            userId = user.id;

            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            // Invalid page number
            const invalidPage = await request(app)
                .get("/api/jobs?page=0")
                .set("Authorization", `Bearer ${token}`);

            expect(invalidPage.status).toBe(400);
            expect(invalidPage.body.message).toBe(
                "page must be >= 1 and limit must be between 1 and 100"
            );

            // Invalid limit
            const invalidLimit = await request(app)
                .get("/api/jobs?limit=101")
                .set("Authorization", `Bearer ${token}`);

            expect(invalidLimit.status).toBe(400);

            // Invalid status
            const invalidStatus = await request(app)
                .get("/api/jobs?status=UNKNOWN")
                .set("Authorization", `Bearer ${token}`);

            expect(invalidStatus.status).toBe(400);
            expect(invalidStatus.body.message).toBe("Invalid job status");
        } finally {
            if (userId) {
                await prisma.user.deleteMany({
                    where: { id: userId },
                });
            }
        }
    });


    it("should allow the owner to cancel their pending job", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `cancel-owner-${Date.now()}@example.com`,
                    name: "Cancel Owner Test",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    userId: user.id,
                    title: "Owner Cancel Test Job",
                    status: "PENDING",
                },
            });

            jobId = job.id;

            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            const response = await request(app)
                .post(`/api/jobs/${job.id}/cancel`)
                .set("Authorization", `Bearer ${token}`);

            expect(response.status).toBe(200);

            const cancelledJob = await prisma.job.findUnique({
                where: { id: job.id },
            });

            expect(cancelledJob).not.toBeNull();
            expect(cancelledJob?.status).toBe("CANCELLED");
        } finally {
            if (jobId) {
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


    it("should allow the owner to delete their pending job", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `delete-owner-${Date.now()}@example.com`,
                    name: "Delete Owner Test",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    userId: user.id,
                    title: "Owner Delete Test Job",
                    status: "PENDING",
                },
            });

            jobId = job.id;

            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            const response = await request(app)
                .delete(`/api/jobs/${job.id}`)
                .set("Authorization", `Bearer ${token}`);

            expect(response.status).toBe(200);

            const deletedJob = await prisma.job.findUnique({
                where: { id: job.id },
            });

            expect(deletedJob).toBeNull();

            // Job is already deleted; avoid unnecessary cleanup
            jobId = undefined;
        } finally {
            if (jobId) {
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


    it("should allow the owner to retry their failed job", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `retry-owner-${Date.now()}@example.com`,
                    name: "Retry Owner Test",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    userId: user.id,
                    title: "Owner Retry Test Job",
                    status: "FAILED",
                },
            });

            jobId = job.id;

            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            const response = await request(app)
                .post(`/api/jobs/${job.id}/retry`)
                .set("Authorization", `Bearer ${token}`);

            expect(response.status).toBe(202);
            expect(response.body.success).toBe(true);
            expect(response.body.data.jobId).toBe(job.id);
            expect(response.body.data.status).toBe("PENDING");

            // Verify job status changed in PostgreSQL
            const retriedJob = await prisma.job.findUnique({
                where: { id: job.id },
            });

            expect(retriedJob?.status).toBe("PENDING");

            // Verify the retry outbox event was created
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
                // Remove only the retry event created for this job
                await prisma.outboxEvent.deleteMany({
                    where: {
                        eventType: "JOB_RETRIED",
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

    it("should reject retrying a job that is not failed", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `retry-conflict-${Date.now()}@example.com`,
                    name: "Retry Conflict Test",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    userId: user.id,
                    title: "Pending Retry Conflict Job",
                    status: "PENDING",
                },
            });

            jobId = job.id;

            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            const response = await request(app)
                .post(`/api/jobs/${job.id}/retry`)
                .set("Authorization", `Bearer ${token}`);

            expect(response.status).toBe(409);
            expect(response.body.message).toBe(
                "Cannot retry a job with status PENDING"
            );

            const unchangedJob = await prisma.job.findUnique({
                where: { id: job.id },
            });

            expect(unchangedJob?.status).toBe("PENDING");
        } finally {
            if (jobId) {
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


    it("should reject cancelling or deleting a completed job", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `completed-job-${Date.now()}@example.com`,
                    name: "Completed Job Test",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    userId: user.id,
                    title: "Completed Job State Test",
                    status: "COMPLETED",
                },
            });

            jobId = job.id;

            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            const cancelResponse = await request(app)
                .post(`/api/jobs/${job.id}/cancel`)
                .set("Authorization", `Bearer ${token}`);

            expect(cancelResponse.status).toBe(409);

            const deleteResponse = await request(app)
                .delete(`/api/jobs/${job.id}`)
                .set("Authorization", `Bearer ${token}`);

            expect(deleteResponse.status).toBe(409);

            // The completed job must remain unchanged
            const unchangedJob = await prisma.job.findUnique({
                where: { id: job.id },
            });

            expect(unchangedJob?.status).toBe("COMPLETED");
        } finally {
            if (jobId) {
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


    it("should return 404 when the requested job does not exist", async () => {
        let userId: string | undefined;
        let jobId: string | undefined;

        try {
            const user = await prisma.user.create({
                data: {
                    email: `missing-job-${Date.now()}@example.com`,
                    name: "Missing Job Test",
                },
            });

            userId = user.id;

            const job = await prisma.job.create({
                data: {
                    userId: user.id,
                    title: "Job That Will Be Removed",
                },
            });

            jobId = job.id;

            // Remove the job directly from the database
            await prisma.job.delete({
                where: { id: job.id },
            });

            const token = jwt.sign(
                { sub: user.id },
                process.env.JWT_SECRET!,
                { expiresIn: "1h" }
            );

            const getResponse = await request(app)
                .get(`/api/jobs/${job.id}`)
                .set("Authorization", `Bearer ${token}`);

            expect(getResponse.status).toBe(404);

            const cancelResponse = await request(app)
                .post(`/api/jobs/${job.id}/cancel`)
                .set("Authorization", `Bearer ${token}`);

            expect(cancelResponse.status).toBe(404);

            const deleteResponse = await request(app)
                .delete(`/api/jobs/${job.id}`)
                .set("Authorization", `Bearer ${token}`);

            expect(deleteResponse.status).toBe(404);

            const retryResponse = await request(app)
                .post(`/api/jobs/${job.id}/retry`)
                .set("Authorization", `Bearer ${token}`);

            expect(retryResponse.status).toBe(404);
        } finally {
            if (jobId) {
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
