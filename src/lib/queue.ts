import { Queue } from "bullmq";
import "dotenv/config";

const connection = {
    host: process.env.REDIS_HOST || "localhost",
    port: Number(process.env.REDIS_PORT) || 6379,
};

export const jobQueue = new Queue("taskforge-jobs", {
    connection,
});

export const deadLetterQueue = new Queue("taskforge-dead-letter", {
    connection,
});