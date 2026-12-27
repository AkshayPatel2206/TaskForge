

import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../src/app.js";
import prisma from "../src/lib/prisma.js";

const testEmails: string[] = [];

afterAll(async () => {
    await prisma.user.deleteMany({
        where: {
            email: { in: testEmails },
        },
    });
});

async function createAuthenticatedUser() {
    const email = `auth-${Date.now()}-${Math.random()}@example.com`;
    const password = "TestPassword123";

    testEmails.push(email);

    await request(app)
        .post("/api/auth/register")
        .send({
            email,
            password,
            name: "Auth Test User",
        });

    const loginResponse = await request(app)
        .post("/api/auth/login")
        .send({ email, password });

    return {
        email,
        userId: loginResponse.body.user.id as string,
        token: loginResponse.body.token as string,
    };
}

describe("Auth API - Registration", () => {
    it("should register a new user successfully", async () => {
        const email = `test-${Date.now()}@example.com`;
        testEmails.push(email);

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
        testEmails.push(email);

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
        testEmails.push(email);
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
        testEmails.push(email);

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

    describe("Auth Middleware - 401 Responses", () => {
        it("should reject requests without Authorization header", async () => {
            const response = await request(app).get("/api/jobs");

            expect(response.status).toBe(401);
            expect(response.body.success).toBe(false);
            expect(response.body.message).toBe("Authentication required");
        });

        it("should reject malformed Bearer header", async () => {
            const response = await request(app)
                .get("/api/jobs")
                .set("Authorization", "BearerXYZ");

            expect(response.status).toBe(401);
            expect(response.body.message).toBe("Authentication required");
        });

        it("should reject an invalid JWT", async () => {
            const response = await request(app)
                .get("/api/jobs")
                .set("Authorization", "Bearer invalid-token");

            expect(response.status).toBe(401);
            expect(response.body.message).toBe("Invalid or expired token");
        });

        it("should reject an expired JWT", async () => {
            const secret = process.env.JWT_SECRET;

            if (!secret) {
                throw new Error("JWT_SECRET is missing in test environment");
            }

            const expiredToken = jwt.sign(
                { sub: "expired-test-user" },
                secret,
                { expiresIn: -1 }
            );

            const response = await request(app)
                .get("/api/jobs")
                .set("Authorization", `Bearer ${expiredToken}`);

            expect(response.status).toBe(401);
            expect(response.body.message).toBe("Invalid or expired token");
        });

        it("should reject a token when its user has been deleted", async () => {
            const { email, token } = await createAuthenticatedUser();

            await prisma.user.delete({
                where: { email },
            });

            const response = await request(app)
                .get("/api/jobs")
                .set("Authorization", `Bearer ${token}`);

            expect(response.status).toBe(401);
            expect(response.body.message).toBe("User no longer exists");
        });
    });

    describe("Auth API - Current User & CORS", () => {
        it("should return the authenticated user from GET /api/auth/me", async () => {
            const { email, userId, token } = await createAuthenticatedUser();

            const response = await request(app)
                .get("/api/auth/me")
                .set("Authorization", `Bearer ${token}`);

            expect(response.status).toBe(200);
            expect(response.body.success).toBe(true);
            expect(response.body.user).toEqual({
                id: userId,
                email,
                name: "Auth Test User",
            });
        });

        it("should reject unauthenticated requests to GET /api/auth/me", async () => {
            const response = await request(app).get("/api/auth/me");

            expect(response.status).toBe(401);
            expect(response.body.success).toBe(false);
        });

        it("should include CORS headers for the allowed frontend origin", async () => {
            const response = await request(app)
                .get("/health")
                .set("Origin", "http://localhost:5173");

            expect(response.status).toBe(200);
            expect(response.headers["access-control-allow-origin"]).toBe(
                "http://localhost:5173"
            );
        });
    });



});
