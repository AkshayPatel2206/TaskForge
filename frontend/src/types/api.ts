export type JobStatus =
  | "PENDING"
  | "RUNNING"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";

export type JobPriority = "HIGH" | "NORMAL" | "LOW";

export type AttemptStatus = "RUNNING" | "SUCCEEDED" | "FAILED";

export interface User {
  id: string;
  email: string;
  name: string | null;
  createdAt?: string;
}

export interface JobAttempt {
  id: string;
  jobId: string;
  attemptNumber: number;
  status: AttemptStatus;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface Job {
  id: string;
  userId: string;
  title: string;
  payload: unknown;
  result: unknown;
  status: JobStatus;
  priority: JobPriority;
  scheduledAt: string | null;
  idempotencyKey: string | null;
  requestHash: string | null;
  recoveryCount: number;
  deadLetteredAt: string | null;
  deadLetterError: string | null;
  createdAt: string;
  updatedAt: string;
  attempts?: JobAttempt[];
}

export interface Pagination {
  page: number;
  limit: number;
  totalJobs: number;
  totalPages: number;
}

export interface JobMetrics {
  jobs: {
    totalJobs: number;
    pending: number;
    running: number;
    completed: number;
    failed: number;
    cancelled: number;
  };
  attempts: {
    totalAttempts: number;
    successfulAttempts: number;
    failedAttempts: number;
    runningAttempts: number;
    retryAttempts: number;
  };
  queue: {
    waiting: number;
    active: number;
    completed: number;
    failed: number;
    delayed: number;
  };
}

export interface ReadyHealth {
  success: boolean;
  status: "ready" | "not ready";
  checks: {
    database: string;
    redis: string;
    worker: string;
    outboxPublisher: string;
  };
  timestamp: string;
}

export interface CreateJobInput {
  title: string;
  payload?: unknown;
  priority?: JobPriority;
  delaySeconds?: number;
  idempotencyKey?: string;
}

export interface ListJobsParams {
  page?: number;
  limit?: number;
  status?: JobStatus;
  priority?: JobPriority;
  scheduled?: "true" | "false";
}

export interface FieldError {
  field: string;
  message: string;
}
