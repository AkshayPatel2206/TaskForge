
import express from "express";
import { randomUUID } from "node:crypto";
import authRoutes from "./routes/auth.routes.js";
import jobRoutes from "./routes/job.routes.js";
import logger from "./lib/logger.js";
import healthRoutes from "./routes/health.routes.js";
import errorMiddleware from "./middleware/error.middleware.js";
import { apiLimiter, authLimiter } from "./middleware/rate-limit.middleware.js";
import helmet from "helmet";
import cors from "cors";

const app = express();

const allowedOrigins = (process.env.CORS_ORIGIN || "http://localhost:5173")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

app.set("query parser", "simple");

app.use(
    cors({
        origin: allowedOrigins,
        methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
        exposedHeaders: ["X-Req-Id"],
    })
);
app.use(helmet());
app.use(express.json({ limit: "1mb" }));

app.use((req, res, next) => {
    const requestId = randomUUID();

    res.locals.requestId = requestId;
    res.setHeader("X-Req-Id", requestId);

    next();
});

// HTTP request logging middleware
app.use((req, res, next) => {
    const startTime = Date.now();

    res.on("finish", () => {
        const duration = Date.now() - startTime;

        logger.info(
            {
                requestId: res.locals.requestId,
                method: req.method,
                url: req.originalUrl,
                statusCode: res.statusCode,
                duration,
            },
            "HTTP request completed"
        );
    });

    next();
});

app.use("/api", apiLimiter);
app.use("/api/auth", authLimiter, authRoutes);
app.use("/api/jobs", jobRoutes);
app.use("/health", healthRoutes);

app.use(errorMiddleware);

export default app;
