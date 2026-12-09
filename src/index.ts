
import dotenv from "dotenv";
dotenv.config();

import app from "./app.js";
import logger from "./lib/logger.js";
import { closeHealthRedis } from "./routes/health.routes.js";
import prisma from "./lib/prisma.js";
import { deadLetterQueue, jobQueue } from "./lib/queue.js";

const PORT = process.env.PORT || 4001;

const server = app.listen(PORT, () => {
    logger.info(
        { port: PORT },
        "TaskForge API started successfully"
    );
});

let isShuttingDown = false;

async function gracefulShutdown(signal: string) {
    if (isShuttingDown) return;
    isShuttingDown = true;

    logger.info(`${signal} received. Shutting down TaskForge API...`);

    try {
        await new Promise<void>((resolve, reject) => {
            server.close((err) => {
                if (err) return reject(err);
                resolve();
            });
        });

        await Promise.all([
            jobQueue.close(),
            deadLetterQueue.close(),
            closeHealthRedis(),
            prisma.$disconnect(),
        ]);

        logger.info("TaskForge API shut down gracefully.");
        process.exit(0);
    } catch (error) {
        logger.error(
            { err: error },
            "Error during TaskForge API graceful shutdown"
        );
        process.exit(1);
    }
}

process.on("SIGINT", () => void gracefulShutdown("SIGINT"));
process.on("SIGTERM", () => void gracefulShutdown("SIGTERM"));
