import { describe, it, expect } from "vitest";
import request from "supertest";
import app from "../src/app.js";

describe("Health API", () => {
    it("should return 200 from the health endpoint", async () => {
        const response = await request(app).get("/health");

        expect(response.status).toBe(200);
        expect(response.headers["x-req-id"]).toBeDefined();
    });
});