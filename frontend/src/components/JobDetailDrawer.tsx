import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Clock,
  Loader2,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { ApiError, jobsApi } from "../lib/api";
import type { AttemptStatus, Job } from "../types/api";
import { PriorityBadge, StatusBadge } from "./JobBadges";

interface JobDetailDrawerProps {
  jobId: string | null;
  busyJobId: string | null;
  onClose: () => void;
  onRetry: (jobId: string) => Promise<void>;
  onCancel: (jobId: string) => Promise<void>;
  onDelete: (jobId: string) => Promise<void>;
}

const attemptStyles: Record<AttemptStatus, string> = {
  SUCCEEDED: "bg-emerald-500/10 text-emerald-400 border-emerald-500/20",
  RUNNING: "bg-indigo-500/10 text-indigo-400 border-indigo-500/20",
  FAILED: "bg-rose-500/10 text-rose-400 border-rose-500/20",
};

function formatDuration(startedAt: string, finishedAt: string | null): string {
  if (!finishedAt) return "in progress";
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  return `${Math.max(0, ms)}ms`;
}

export default function JobDetailDrawer({
  jobId,
  busyJobId,
  onClose,
  onRetry,
  onCancel,
  onDelete,
}: JobDetailDrawerProps) {
  const [job, setJob] = useState<Job | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchJob = useCallback(
    async (silent = false) => {
      if (!jobId) return;
      if (!silent) {
        setIsLoading(true);
      }

      try {
        const data = await jobsApi.get(jobId);
        setJob(data);
        setError(null);
      } catch (err) {
        if (err instanceof ApiError) {
          setError(err.message);
        } else {
          setError("Unable to load job details.");
        }
      } finally {
        setIsLoading(false);
      }
    },
    [jobId]
  );

  useEffect(() => {
    if (!jobId) {
      setJob(null);
      setError(null);
      return;
    }

    void fetchJob(false);
  }, [jobId, fetchJob]);

  useEffect(() => {
    if (!jobId || !job) return;
    if (job.status !== "PENDING" && job.status !== "RUNNING") return;

    const timer = setInterval(() => {
      void fetchJob(true);
    }, 2000);

    return () => clearInterval(timer);
  }, [jobId, job, fetchJob]);

  useEffect(() => {
    if (!jobId) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [jobId, onClose]);

  if (!jobId) {
    return null;
  }

  const isBusy = busyJobId === jobId;

  const handleAction = async (fn: (id: string) => Promise<void>, closeAfter = false) => {
    await fn(jobId);
    if (closeAfter) {
      onClose();
    } else {
      await fetchJob(true);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-40 flex justify-end bg-black/60 backdrop-blur-xs"
    >
      <aside
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-xl flex-col border-l border-slate-800 bg-slate-900 shadow-2xl"
      >
        {/* Drawer Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-6 py-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-base font-semibold text-slate-100">
                {job?.title ?? "Job Details"}
              </h2>
              {job && <StatusBadge status={job.status} />}
              {job && <PriorityBadge priority={job.priority} />}
            </div>
            <p className="font-mono text-xs text-slate-400 break-all">{jobId}</p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void fetchJob(false)}
              disabled={isLoading}
              aria-label="Refresh job details"
              className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close drawer"
              className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {isLoading && !job && (
            <div className="flex items-center justify-center py-16 text-xs text-slate-400 gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading job &amp; attempts...
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-300">
              {error}
            </div>
          )}

          {job && (
            <>
              {/* DLQ Alert */}
              {(job.deadLetteredAt || job.deadLetterError) && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 space-y-1 text-xs">
                  <div className="flex items-center gap-2 font-semibold text-rose-300">
                    <AlertTriangle className="h-4 w-4 text-rose-400" />
                    Dead-Letter Queue Status
                  </div>
                  {job.deadLetteredAt && (
                    <p className="text-rose-200/90">
                      Moved to <span className="font-mono">taskforge-dead-letter</span> at{" "}
                      {new Date(job.deadLetteredAt).toLocaleString()}
                    </p>
                  )}
                  {job.deadLetterError && (
                    <p className="font-mono text-rose-300">
                      DLQ Error: {job.deadLetterError}
                    </p>
                  )}
                </div>
              )}

              {/* Metadata Grid */}
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
                  <p className="text-slate-400">Schedule</p>
                  <p className="mt-1 font-medium text-slate-200">
                    {job.scheduledAt
                      ? new Date(job.scheduledAt).toLocaleString()
                      : "Immediate"}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
                  <p className="text-slate-400">Crash Recoveries</p>
                  <p className="mt-1 font-mono font-medium text-slate-200">
                    {job.recoveryCount} / 3
                  </p>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
                  <p className="text-slate-400">Idempotency Key</p>
                  <p className="mt-1 font-mono text-slate-200 truncate">
                    {job.idempotencyKey || "—"}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
                  <p className="text-slate-400">Created At</p>
                  <p className="mt-1 text-slate-200">
                    {new Date(job.createdAt).toLocaleString()}
                  </p>
                </div>
              </div>

              {/* Payload */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Payload
                </h3>
                <pre className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950 p-3.5 font-mono text-xs text-slate-200">
                  {JSON.stringify(job.payload ?? null, null, 2)}
                </pre>
              </div>

              {/* Result */}
              {job.result !== null && job.result !== undefined && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Result
                  </h3>
                  <pre className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950 p-3.5 font-mono text-xs text-emerald-300">
                    {JSON.stringify(job.result, null, 2)}
                  </pre>
                </div>
              )}

              {/* Attempt Timeline */}
              <div className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Attempt Timeline ({job.attempts?.length ?? 0})
                </h3>

                {!job.attempts || job.attempts.length === 0 ? (
                  <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 text-xs text-slate-400">
                    No execution attempts recorded yet.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {job.attempts.map((attempt) => (
                      <div
                        key={attempt.id}
                        className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 space-y-2 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-200">
                            Attempt #{attempt.attemptNumber}
                          </span>
                          <span
                            className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${attemptStyles[attempt.status]}`}
                          >
                            {attempt.status}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-3 text-slate-400 font-mono">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3" />
                            {new Date(attempt.startedAt).toLocaleTimeString()}
                          </span>
                          <span>•</span>
                          <span>
                            Duration: {formatDuration(attempt.startedAt, attempt.finishedAt)}
                          </span>
                        </div>

                        {attempt.errorMessage && (
                          <div className="rounded-lg border border-rose-500/20 bg-rose-500/10 px-3 py-2 font-mono text-rose-300">
                            {attempt.errorMessage}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Drawer Footer Actions */}
        {job && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-900 px-6 py-4">
            <div className="flex flex-wrap items-center gap-2">
              {job.status === "FAILED" && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleAction(onRetry)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Retry Job
                </button>
              )}

              {job.status === "PENDING" && (
                <>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleAction(onCancel)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Cancel Job
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleAction(onDelete, true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Job
                  </button>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Close
            </button>
          </div>
        )}
      </aside>
    </div>
  );
}
