
import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import { Redis } from "ioredis";
import app from "../src/app.js";
import { closeHealthRedis } from "../src/routes/health.routes.js";

const redis = new Redis({
    host: process.env.REDIS_HOST || "localhost",
    port: Number(process.env.REDIS_PORT || 6379),
});

const workerKey = "taskforge:health:worker";
const publisherKey = "taskforge:health:outbox-publisher";

afterAll(async () => {
    await redis.del(workerKey, publisherKey);
    await redis.quit();
    await closeHealthRedis();
});

describe("Health API", () => {
    it("should return 200 from the health endpoint", async () => {
        const response = await request(app).get("/health");

        expect(response.status).toBe(200);
        expect(response.headers["x-req-id"]).toBeDefined();
    });

    it("should return 503 when worker and outbox heartbeats are missing", async () => {
        await redis.del(workerKey, publisherKey);

        const response = await request(app).get("/health/ready");

        expect(response.status).toBe(503);
        expect(response.body.success).toBe(false);
        expect(response.body.status).toBe("not ready");

        expect(response.body.checks).toEqual({
            database: "connected",
            redis: "connected",
            worker: "stopped",
            outboxPublisher: "stopped",
        });
    });

    it("should return 200 when database, Redis, worker and outbox are healthy", async () => {
        await redis.set(workerKey, "test-worker", "EX", 30);
        await redis.set(publisherKey, "test-publisher", "EX", 30);

        const response = await request(app).get("/health/ready");

        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);
        expect(response.body.status).toBe("ready");

        expect(response.body.checks).toEqual({
            database: "connected",
            redis: "connected",
            worker: "running",
            outboxPublisher: "running",
        });
    });
});
