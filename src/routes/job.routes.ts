import { jobQueue } from "../lib/queue.js";
import { Router } from "express";
import { JobPriority, JobStatus, Prisma } from "@prisma/client";
import prisma from "../lib/prisma.js";
import { isAuthenticated } from "../middleware/auth.middleware.js";
import { createJobSchema } from "../schemas/job.schema.js";
import logger from "../lib/logger.js";
import { createHash } from "node:crypto";
const router = Router();

router.use(isAuthenticated);

router.get("/metrics", async (req, res, next) => {
  try {
    const userId = req.user!.id;

    const [
      totalJobs,
      pending,
      running,
      completed,
      failed,
      cancelled,

      totalAttempts,
      successfulAttempts,
      failedAttempts,
      runningAttempts,
      retryAttempts,
    ] = await prisma.$transaction([
      // Job metrics
      prisma.job.count({ where: { userId } }),
      prisma.job.count({ where: { userId, status: "PENDING" } }),
      prisma.job.count({ where: { userId, status: "RUNNING" } }),
      prisma.job.count({ where: { userId, status: "COMPLETED" } }),
      prisma.job.count({ where: { userId, status: "FAILED" } }),
      prisma.job.count({ where: { userId, status: "CANCELLED" } }),

      // Attempt metrics
      prisma.jobAttempt.count({
        where: { job: { userId } },
      }),
      prisma.jobAttempt.count({
        where: { job: { userId }, status: "SUCCEEDED" },
      }),
      prisma.jobAttempt.count({
        where: { job: { userId }, status: "FAILED" },
      }),
      prisma.jobAttempt.count({
        where: { job: { userId }, status: "RUNNING" },
      }),
      prisma.jobAttempt.count({
        where: { job: { userId }, attemptNumber: { gt: 1 } },
      }),
    ]);

    // BullMQ queue metrics
    const queueCounts = await jobQueue.getJobCounts(
      "wait",
      "active",
      "completed",
      "failed",
      "delayed",
      //"paused",
    );

    res.status(200).json({
      success: true,
      data: {
        jobs: {
          totalJobs,
          pending,
          running,
          completed,
          failed,
          cancelled,
        },
        attempts: {
          totalAttempts,
          successfulAttempts,
          failedAttempts,
          runningAttempts,
          retryAttempts,
        },
        queue: {
          waiting: queueCounts.wait,
          active: queueCounts.active,
          completed: queueCounts.completed,
          failed: queueCounts.failed,
          delayed: queueCounts.delayed,
          // paused: queueCounts.paused,
        },
      },
    });
  } catch (error) {
    return next(error);
  }
});
router.get("/", async (req, res, next) => {
  try {

    const page = Number(req.query.page ?? 1);
    const limit = Number(req.query.limit ?? 10);
    const status = req.query.status;
    const priority = req.query.priority;
    const scheduled = req.query.scheduled;

    if (
      !Number.isInteger(page) ||
      !Number.isInteger(limit) ||
      page < 1 ||
      limit < 1 ||
      limit > 100
    ) {
      res.status(400).json({
        success: false,
        message: "page must be >= 1 and limit must be between 1 and 100",
      });
      return;
    }

    const validStatuses = [
      "PENDING",
      "RUNNING",
      "COMPLETED",
      "FAILED",
      "CANCELLED",
    ];

    if (
      status !== undefined &&
      (typeof status !== "string" || !validStatuses.includes(status))
    ) {
      res.status(400).json({
        success: false,
        message: "Invalid job status",
      });
      return;
    }

    const validPriorities = ["HIGH", "NORMAL", "LOW"];

    if (
      priority !== undefined &&
      (typeof priority !== "string" || !validPriorities.includes(priority))
    ) {
      res.status(400).json({
        success: false,
        message: "Invalid job priority",
      });
      return;
    }

    if (
      scheduled !== undefined &&
      scheduled !== "true" &&
      scheduled !== "false"
    ) {
      res.status(400).json({
        success: false,
        message: "Invalid scheduled filter. Must be 'true' or 'false'",
      });
      return;
    }

    const where: Prisma.JobWhereInput = {
      userId: req.user!.id,
      ...(typeof status === "string" ? { status: status as JobStatus } : {}),
      ...(typeof priority === "string" ? { priority: priority as JobPriority } : {}),
      ...(scheduled === "true" ? { scheduledAt: { not: null } } : {}),
      ...(scheduled === "false" ? { scheduledAt: null } : {}),
    };

    const [jobs, totalJobs] = await prisma.$transaction([
      prisma.job.findMany({
        where,
        orderBy: {
          createdAt: "desc",
        },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.job.count({ where }),
    ])
    res.status(200).json({
      success: true,
      data: jobs,
      pagination: {
        page,
        limit,
        totalJobs,
        totalPages: Math.ceil(totalJobs / limit),
      },
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/failed", async (req, res, next) => {
  try {
    const jobs = await prisma.job.findMany({
      where: {
        userId: req.user!.id,
        status: "FAILED",
      },
      include: {
        attempts: {
          orderBy: {
            attemptNumber: "asc",
          },
        },
      },
      orderBy: {
        updatedAt: "desc",
      },
    });

    res.status(200).json({
      success: true,
      data: jobs,
    });
  } catch (error) {
    return next(error);
  }
});
router.get("/:id", async (req, res, next) => {
  try {
    const job = await prisma.job.findFirst({
      where: {
        id: req.params.id,
        userId: req.user!.id,
      },
      include: {
        attempts: {
          orderBy: {
            attemptNumber: "asc"
          }
        }
      }
    });

    if (!job) {
      res.status(404).json({
        success: false,
        message: "Job not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: job,
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/", async (req, res, next) => {
  const validation = createJobSchema.safeParse(req.body);

  if (!validation.success) {
    return next(validation.error);
  }

  const { title, payload, priority, delaySeconds } = validation.data;
  const rawIdempotencyKey = req.header("Idempotency-Key");
  const idempotencyKey = rawIdempotencyKey?.trim();

  if (
    rawIdempotencyKey !== undefined &&
    (!idempotencyKey || idempotencyKey.length > 255)
  ) {
    res.status(400).json({
      success: false,
      message: "Idempotency-Key must be between 1 and 255 characters",
    });
    return;
  }

  const requestHash = createHash("sha256")
    .update(JSON.stringify({
      title,
      payload: payload ?? null,
      priority,
      delaySeconds,
    }))
    .digest("hex");

  try {
    if (idempotencyKey) {
      const existingJob = await prisma.job.findUnique({
        where: {
          userId_idempotencyKey: {
            userId: req.user!.id,
            idempotencyKey
          },
        },
      })

      if (existingJob) {

        if (existingJob.requestHash !== requestHash) {
          return res.status(409).json({
            success: false,
            message: "Idempotency key already used with a different request.",
          });
        }
        return res.status(200).json({
          success: true,
          data: existingJob,
          message: "Job already exists. Returning existing job.",
        });
      }
    }

    // Create Job and OutboxEvent in one transaction
    const result = await prisma.$transaction(async (tx) => {

      // 1. Create Job in PostgreSQL
      const job = await tx.job.create({
        data: {
          userId: req.user!.id,
          title,
          priority,
          scheduledAt: delaySeconds > 0
            ? new Date(Date.now() + delaySeconds * 1000)
            : null,
          ...(payload !== undefined
            ? { payload: payload as object }
            : {}),
          ...(idempotencyKey ? { idempotencyKey } : {}),
          ...(idempotencyKey ? { requestHash } : {}),

        },
      });

      // 2. Create Outbox Event in PostgreSQL
      await tx.outboxEvent.create({
        data: {
          eventType: "JOB_CREATED",
          payload: {
            jobId: job.id,
            correlationId: res.locals.requestId,
          },
        },
      });

      return { job };
    });

    // Return successful response
    res.status(201).json({
      success: true,
      data: result.job,
      message: "Job created successfully. Awaiting queue publishing.",
    });

  } catch (error) {
    if (
      idempotencyKey &&
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "P2002"
    ) {
      const existingJob = await prisma.job.findUnique({
        where: {
          userId_idempotencyKey: {
            userId: req.user!.id,
            idempotencyKey,
          },
        },
      });



      if (existingJob) {
        if (existingJob.requestHash !== requestHash) {
          return res.status(409).json({
            success: false,
            message: "Idempotency key already used with a different request.",
          });
        }

        return res.status(200).json({
          success: true,
          data: existingJob,
          message: "Job already exists. Returning existing job.",
        });
      }


    }

    return next(error);
  }
});

router.delete("/:id", async (req, res, next) => {
  try {
    const job = await prisma.job.findFirst({
      where: {
        id: req.params.id,
        userId: req.user!.id,
      }
    });

    if (!job) {
      res.status(404).json({
        success: false,
        message: "Job not found",
      });
      return;
    }

    if (job.status !== "PENDING") {
      res.status(409).json({
        success: false,
        message: `Cannot delete a job with status ${job.status}`,
      });
      return;
    }

    const deleted = await prisma.job.deleteMany({
      where: {
        id: job.id,
        userId: req.user!.id,
        status: "PENDING",
      },
    })

    if (deleted.count === 0) {
      res.status(409).json({
        success: false,
        message: "Job status changed; try again",
      });
      return;
    }

    try {
      await jobQueue.remove(job.id);
    } catch (queueError) {
      logger.warn(
        { jobId: job.id, err: queueError },
        "Could not remove deleted job from BullMQ"
      );
    }

    res.status(200).json({
      success: true,
      message: "Pending job deleted successfully",
    });


  } catch (error) {
    return next(error);
  }
})
router.post("/:id/cancel", async (req, res, next) => {
  try {
    const job = await prisma.job.findFirst({
      where: {
        id: req.params.id,
        userId: req.user!.id,
      },
    });

    if (!job) {
      res.status(404).json({
        success: false,
        message: "Job not found",
      });
      return;
    }

    if (job.status !== "PENDING") {
      res.status(409).json({
        success: false,
        message: `Cannot cancel a job with status ${job.status}`,
      });
      return;
    }

    const updated = await prisma.job.updateMany({
      where: {
        id: job.id,
        userId: req.user!.id,
        status: "PENDING",
      },
      data: {
        status: "CANCELLED",
      },
    });

    if (updated.count === 0) {
      res.status(409).json({
        success: false,
        message: "Job status changed; try again",
      });
      return;
    }

    try {
      await jobQueue.remove(job.id);
    } catch (queueError) {
      logger.warn(
        { jobId: job.id, err: queueError },
        "Could not remove cancelled job from BullMQ"
      );
    }

    res.status(200).json({
      success: true,
      message: "Job cancelled successfully",
    });
  } catch (error) {
    return next(error);
  }
});


router.post("/:id/retry", async (req, res, next) => {
  try {
    const job = await prisma.job.findFirst({
      where: {
        id: req.params.id,
        userId: req.user!.id,
      },
    });

    if (!job) {
      res.status(404).json({
        success: false,
        message: "Job not found",
      });
      return;
    }

    if (job.status !== "FAILED") {
      res.status(409).json({
        success: false,
        message: `Cannot retry a job with status ${job.status}`,
      });
      return;
    }

    // Reset FAILED job to PENDING and emit an outbox event atomically.
    const retried = await prisma.$transaction(async (tx) => {
      const updated = await tx.job.updateMany({
        where: {
          id: job.id,
          userId: req.user!.id,
          status: "FAILED",
        },
        data: {
          status: "PENDING",
          result: Prisma.DbNull,
          deadLetteredAt: null,
          deadLetterError: null,
        },
      });

      if (updated.count === 0) {
        return false;
      }

      await tx.outboxEvent.create({
        data: {
          eventType: "JOB_RETRIED",
          payload: {
            jobId: job.id,
            correlationId: res.locals.requestId,
          },
        },
      });

      return true;
    });

    if (!retried) {
      res.status(409).json({
        success: false,
        message: "Job status changed; please try again",
      });
      return;
    }

    res.status(202).json({
      success: true,
      message: "Job retry queued successfully. Awaiting queue publishing.",
      data: {
        jobId: job.id,
        status: "PENDING",
      },
    });
  } catch (error) {
    return next(error);
  }
});




export default router;
