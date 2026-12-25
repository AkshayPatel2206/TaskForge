import dotenv from "dotenv";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";

dotenv.config({
    path: ".env.test",
    override: true,
});

if (!process.env.DATABASE_URL?.includes("/taskforge_test?")) {
    throw new Error("Benchmark must run against the taskforge_test database");
}

if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is missing from .env.test");
}

process.env.NODE_ENV = "test";
process.env.LOG_LEVEL ??= "warn";

const totalJobs = Number(process.env.BENCHMARK_JOBS || process.argv[2] || 100);
const batchSize = Number(process.env.BENCHMARK_BATCH_SIZE || 25);
const taskDurationMs = Number(process.env.BENCHMARK_TASK_MS || 10);

if (!Number.isInteger(totalJobs) || totalJobs < 1) {
    throw new Error("BENCHMARK_JOBS must be a positive integer");
}

if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error("BENCHMARK_BATCH_SIZE must be a positive integer");
}

function percentile(sortedValues: number[], p: number): number {
    if (sortedValues.length === 0) return 0;
    const index = Math.min(
        sortedValues.length - 1,
        Math.ceil((p / 100) * sortedValues.length) - 1
    );
    return sortedValues[index];
}

function formatRate(count: number, durationMs: number): string {
    if (durationMs <= 0) return "0.00";
    return ((count / durationMs) * 1000).toFixed(2);
}

async function runBenchmark() {
    const [
        { default: app },
        { default: prisma },
        { jobQueue, deadLetterQueue },
        { worker, heartbeatRedis, heartbeatTimer },
        {
            publishPendingEvents,
            heartbeatRedis: publisherRedis,
            heartbeatTimer: publisherHeartbeatTimer,
        },
    ] = await Promise.all([
        import("../app.js"),
        import("../lib/prisma.js"),
        import("../lib/queue.js"),
        import("../workers/worker.js"),
        import("../workers/outbox-publisher.js"),
    ]);

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
        const instance = app.listen(0, () => resolve(instance));
    });

    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    let userId: string | undefined;
    const jobIds: string[] = [];

    try {
        await worker.waitUntilReady();

        const user = await prisma.user.create({
            data: {
                email: `benchmark-${Date.now()}@example.com`,
                name: "Benchmark User",
            },
        });
        userId = user.id;

        const token = jwt.sign(
            { sub: user.id },
            process.env.JWT_SECRET!,
            { expiresIn: "1h" }
        );

        console.log(
            `Starting TaskForge benchmark: ${totalJobs} jobs (batchSize=${batchSize}, taskDurationMs=${taskDurationMs})...`
        );

        // Phase 1: Concurrent HTTP API job ingestion
        const apiLatenciesMs: number[] = [];
        const ingestionStart = performance.now();

        for (let offset = 0; offset < totalJobs; offset += batchSize) {
            const currentBatch = Math.min(batchSize, totalJobs - offset);

            const responses = await Promise.all(
                Array.from({ length: currentBatch }, async (_, idx) => {
                    const jobNumber = offset + idx + 1;
                    const reqStart = performance.now();

                    const response = await fetch(`${baseUrl}/api/jobs`, {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            Authorization: `Bearer ${token}`,
                        },
                        body: JSON.stringify({
                            title: `Benchmark Job ${jobNumber}`,
                            payload: { durationMs: taskDurationMs },
                            priority: "NORMAL",
                        }),
                    });

                    const reqDuration = performance.now() - reqStart;
                    apiLatenciesMs.push(reqDuration);

                    if (response.status !== 201) {
                        const body = await response.text();
                        throw new Error(
                            `Job creation failed with ${response.status}: ${body}`
                        );
                    }

                    const json = (await response.json()) as {
                        data: { id: string };
                    };
                    return json.data.id;
                })
            );

            jobIds.push(...responses);
        }

        const ingestionDurationMs = performance.now() - ingestionStart;

        // Phase 2: Drain outbox events to BullMQ (pause queue so worker throughput is measured cleanly)
        await jobQueue.pause();
        const outboxStart = performance.now();
        while (true) {
            const remainingPending = await prisma.outboxEvent.count({
                where: {
                    status: "PENDING",
                    eventType: "JOB_CREATED",
                    OR: jobIds.map((id) => ({
                        payload: {
                            path: ["jobId"],
                            equals: id,
                        },
                    })),
                },
            });

            if (remainingPending === 0) break;
            await publishPendingEvents();
        }
        const outboxDurationMs = performance.now() - outboxStart;

        // Phase 3: Resume queue and wait for worker completion across all jobs
        const workerStart = performance.now();
        await jobQueue.resume();
        const timeoutMs = Math.max(30_000, totalJobs * 250);

        while (true) {
            const completedCount = await prisma.job.count({
                where: {
                    id: { in: jobIds },
                    status: "COMPLETED",
                },
            });

            if (completedCount === totalJobs) {
                break;
            }

            if (performance.now() - workerStart > timeoutMs) {
                throw new Error(
                    `Benchmark timed out: ${completedCount}/${totalJobs} jobs completed`
                );
            }

            await new Promise((resolve) => setTimeout(resolve, 100));
        }

        const workerDurationMs = performance.now() - workerStart;
        const totalDurationMs = performance.now() - ingestionStart;

        // Integrity verification
        const [failedCount, attemptCount] = await Promise.all([
            prisma.job.count({
                where: {
                    id: { in: jobIds },
                    status: "FAILED",
                },
            }),
            prisma.jobAttempt.count({
                where: {
                    jobId: { in: jobIds },
                },
            }),
        ]);

        const sortedLatencies = [...apiLatenciesMs].sort((a, b) => a - b);
        const avgLatency =
            sortedLatencies.reduce((sum, val) => sum + val, 0) /
            sortedLatencies.length;

        console.log("\n=== TaskForge Benchmark Results ===");
        console.log(`Jobs Submitted     : ${totalJobs}`);
        console.log(`Jobs Completed     : ${totalJobs - failedCount} (Failed: ${failedCount})`);
        console.log(`Total Attempts     : ${attemptCount}`);
        console.log(`API Ingestion      : ${ingestionDurationMs.toFixed(1)} ms (${formatRate(totalJobs, ingestionDurationMs)} req/s)`);
        console.log(`API Latency (avg)  : ${avgLatency.toFixed(2)} ms`);
        console.log(`API Latency (p50)  : ${percentile(sortedLatencies, 50).toFixed(2)} ms`);
        console.log(`API Latency (p95)  : ${percentile(sortedLatencies, 95).toFixed(2)} ms`);
        console.log(`API Latency (max)  : ${percentile(sortedLatencies, 100).toFixed(2)} ms`);
        console.log(`Outbox Publish     : ${outboxDurationMs.toFixed(1)} ms (${formatRate(totalJobs, outboxDurationMs)} events/s)`);
        console.log(`Worker Processing  : ${workerDurationMs.toFixed(1)} ms (${formatRate(totalJobs, workerDurationMs)} jobs/s, limiter=10/s)`);
        console.log(`End-to-End Total   : ${totalDurationMs.toFixed(1)} ms`);
    } finally {
        await new Promise<void>((resolve) => {
            server.close(() => resolve());
        });

        await worker.close();

        clearInterval(heartbeatTimer);
        clearInterval(publisherHeartbeatTimer);

        await jobQueue.resume().catch(() => { });

        await Promise.all([
            heartbeatRedis.del("taskforge:health:worker").catch(() => { }),
            publisherRedis.del("taskforge:health:outbox-publisher").catch(() => { }),
        ]);

        if (jobIds.length > 0) {
            await Promise.all(
                jobIds.map((id) => jobQueue.remove(id).catch(() => { }))
            );

            await prisma.outboxEvent.deleteMany({
                where: {
                    OR: jobIds.map((id) => ({
                        payload: {
                            path: ["jobId"],
                            equals: id,
                        },
                    })),
                },
            });

            await prisma.jobAttempt.deleteMany({
                where: { jobId: { in: jobIds } },
            });

            await prisma.job.deleteMany({
                where: { id: { in: jobIds } },
            });
        }

        if (userId) {
            await prisma.user.deleteMany({
                where: { id: userId },
            });
        }

        await Promise.all([
            heartbeatRedis.quit(),
            publisherRedis.quit(),
            jobQueue.close(),
            deadLetterQueue.close(),
            prisma.$disconnect(),
        ]);
    }
}

runBenchmark().catch((error) => {
    console.error("Benchmark failed:", error);
    process.exitCode = 1;
});
