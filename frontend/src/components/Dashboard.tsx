import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  LogOut,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { ApiError, healthApi, jobsApi } from "../lib/api";
import type {
  Job,
  JobMetrics,
  ListJobsParams,
  Pagination,
  ReadyHealth,
} from "../types/api";
import HealthStrip from "./HealthStrip";
import MetricsGrid from "./MetricsGrid";
import JobsTable from "./JobsTable";
import CreateJobModal from "./CreateJobModal";
import JobDetailDrawer from "./JobDetailDrawer";

const INITIAL_PAGINATION: Pagination = {
  page: 1,
  limit: 10,
  totalJobs: 0,
  totalPages: 1,
};

export default function Dashboard() {
  const { user, logout } = useAuth();

  const [health, setHealth] = useState<ReadyHealth | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [metrics, setMetrics] = useState<JobMetrics | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [pagination, setPagination] = useState<Pagination>(INITIAL_PAGINATION);
  const [filters, setFilters] = useState<ListJobsParams>({
    page: 1,
    limit: 10,
  });

  const [autoRefresh, setAutoRefresh] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [isCreateOpen, setIsCreateOpen] = useState(false);

  const loadDashboard = useCallback(
    async (silent = false) => {
      if (!silent) {
        setIsRefreshing(true);
      }

      try {
        const [healthRes, metricsRes, jobsRes] = await Promise.all([
          healthApi.ready().catch(() => null),
          jobsApi.metrics(),
          jobsApi.list(filters),
        ]);

        setHealth(healthRes);
        setMetrics(metricsRes);
        setJobs(jobsRes.data);
        setPagination(jobsRes.pagination);
        setError(null);
      } catch (err) {
        if (err instanceof ApiError) {
          setError(err.message);
        } else {
          setError("Unable to reach the TaskForge API.");
        }
      } finally {
        setHealthLoading(false);
        setIsRefreshing(false);
      }
    },
    [filters]
  );

  useEffect(() => {
    void loadDashboard(false);
  }, [loadDashboard]);

  useEffect(() => {
    if (!autoRefresh) return;

    const timer = setInterval(() => {
      void loadDashboard(true);
    }, 5000);

    return () => clearInterval(timer);
  }, [autoRefresh, loadDashboard]);

  const handleJobAction = async (
    jobId: string,
    action: () => Promise<unknown>,
    successMessage: string
  ) => {
    setBusyJobId(jobId);
    setError(null);
    setNotice(null);

    try {
      await action();
      setNotice(successMessage);
      await loadDashboard(true);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Failed to update job.");
      }
    } finally {
      setBusyJobId(null);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Top Navbar */}
      <header className="sticky top-0 z-20 border-b border-slate-800 bg-slate-900/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-500 text-sm font-bold text-white shadow-lg shadow-indigo-500/20">
              TF
            </div>
            <div className="min-w-0">
              <h1 className="text-base font-semibold tracking-tight truncate">
                TaskForge
              </h1>
              <p className="text-xs text-slate-400 truncate">
                {user?.name ? `${user.name} (${user.email})` : user?.email}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setAutoRefresh((prev) => !prev)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                autoRefresh
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                  : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
              }`}
            >
              Auto-refresh: {autoRefresh ? "5s" : "Off"}
            </button>

            <button
              type="button"
              onClick={() => void loadDashboard(false)}
              disabled={isRefreshing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`}
              />
              Refresh
            </button>

            <button
              type="button"
              onClick={() => setIsCreateOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-400 transition"
            >
              <Plus className="h-3.5 w-3.5" />
              New Job
            </button>

            <button
              type="button"
              onClick={logout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {/* Error / Action Notice */}
        {error && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-rose-300 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {notice && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-300">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span>{notice}</span>
            </div>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-emerald-300 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* System Readiness */}
        <HealthStrip health={health} isLoading={healthLoading} />

        {/* Metrics */}
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-slate-200">
            Queue &amp; Job Metrics
          </h2>
          <MetricsGrid metrics={metrics} />
        </section>

        {/* Jobs Table */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-200">
              Jobs ({pagination.totalJobs})
            </h2>
          </div>

          <JobsTable
            jobs={jobs}
            pagination={pagination}
            filters={filters}
            busyJobId={busyJobId}
            onFilterChange={(next) =>
              setFilters((prev) => ({ ...prev, ...next }))
            }
            onPageChange={(page) =>
              setFilters((prev) => ({ ...prev, page }))
            }
            onSelectJob={(job) => setSelectedJobId(job.id)}
            onRetry={(id) =>
              void handleJobAction(
                id,
                () => jobsApi.retry(id),
                "Job retry queued."
              )
            }
            onCancel={(id) =>
              void handleJobAction(
                id,
                () => jobsApi.cancel(id),
                "Job cancelled."
              )
            }
            onDelete={(id) =>
              void handleJobAction(
                id,
                () => jobsApi.remove(id),
                "Job deleted."
              )
            }
          />
        </section>
      </main>

      <CreateJobModal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        onCreated={async (message) => {
          setNotice(message);
          await loadDashboard(true);
        }}
      />

      <JobDetailDrawer
        jobId={selectedJobId}
        busyJobId={busyJobId}
        onClose={() => setSelectedJobId(null)}
        onRetry={(id) =>
          handleJobAction(id, () => jobsApi.retry(id), "Job retry queued.")
        }
        onCancel={(id) =>
          handleJobAction(id, () => jobsApi.cancel(id), "Job cancelled.")
        }
        onDelete={async (id) => {
          await handleJobAction(id, () => jobsApi.remove(id), "Job deleted.");
          setSelectedJobId(null);
        }}
      />
    </div>
  );
}
