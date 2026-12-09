
import { describe, it, expect } from "vitest";
import request from "supertest";
import app from "../src/app.js";

describe("Auth API - Registration", () => {
    it("should register a new user successfully", async () => {
        const email = `test-${Date.now()}@example.com`;

        const response = await request(app)
            .post("/api/auth/register")
            .send({
                email,
                password: "TestPassword123",
                name: "Test User",
            });

        expect(response.status).toBe(201);
        expect(response.body.success).toBe(true);
        expect(response.body.user.email).toBe(email);
        expect(response.body.user.name).toBe("Test User");

        // Password hash should never be returned to the client
        expect(response.body.user.passwordHash).toBeUndefined();
    });

    it("should reject registration with an existing email", async () => {
        const email = `duplicate-${Date.now()}@example.com`;

        // Register the user first
        await request(app)
            .post("/api/auth/register")
            .send({
                email,
                password: "TestPassword123",
                name: "Duplicate Test",
            });

        // Try registering with the same email again
        const response = await request(app)
            .post("/api/auth/register")
            .send({
                email,
                password: "AnotherPassword123",
                name: "Another User",
            });

        expect(response.status).toBe(409);
        expect(response.body.success).toBe(false);
        expect(response.body.message).toBe("Email is already registered");
    });


    it("should reject invalid registration data", async () => {
        const response = await request(app)
            .post("/api/auth/register")
            .send({
                email: "not-an-email",
                password: "123",
            });

        expect(response.status).toBe(400);
        expect(response.body.success).toBe(false);
    });

    it("should login successfully with correct credentials", async () => {
        const email = `login-${Date.now()}@example.com`;
        const password = "TestPassword123";

        // Register user first
        await request(app)
            .post("/api/auth/register")
            .send({
                email,
                password,
                name: "Login Test",
            });

        // Login with correct credentials
        const response = await request(app)
            .post("/api/auth/login")
            .send({
                email,
                password,
            });

        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);
        expect(response.body.token).toBeDefined();
        expect(response.body.user.email).toBe(email);
    });

    it("should reject login with incorrect password", async () => {
        const email = `wrong-password-${Date.now()}@example.com`;

        await request(app)
            .post("/api/auth/register")
            .send({
                email,
                password: "CorrectPassword123",
            });

        const response = await request(app)
            .post("/api/auth/login")
            .send({
                email,
                password: "WrongPassword123",
            });

        expect(response.status).toBe(401);
        expect(response.body.success).toBe(false);
        expect(response.body.message).toBe("Invalid email or password");
    });

});
