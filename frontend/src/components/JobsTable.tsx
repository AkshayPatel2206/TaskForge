
import type { Job } from "../types/api";
import type { Pagination, ListJobsParams } from "../types/api";

import { StatusBadge, PriorityBadge } from "./JobBadges";

interface JobsTableProps {
    jobs: Job[];
    pagination: Pagination;
    filters: ListJobsParams;
    busyJobId: string | null;

    onFilterChange: (filters: Partial<ListJobsParams>) => void;
    onPageChange: (page: number) => void;
    onSelectJob: (job: Job) => void;
    onRetry: (jobId: string) => void;
    onCancel: (jobId: string) => void;
    onDelete: (jobId: string) => void;
}

export default function JobsTable({
    jobs,
    pagination,
    filters,
    busyJobId,
    onFilterChange,
    onPageChange,
    onSelectJob,
    onRetry,
    onCancel,
    onDelete,
}: JobsTableProps) {
    const totalPages = Math.max(1, pagination.totalPages);

    const handleFilterChange = (
        key: keyof ListJobsParams,
        value: string
    ) => {
        onFilterChange({
            [key]: value === "" ? undefined : value,
            page: 1,
        });
    };

    const stopClick = (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
    };

    return (
        <div className="space-y-4">

            {/* Filter Bar */}
            <div className="flex flex-wrap items-center gap-3">

                <select
                    value={filters.status ?? ""}
                    onChange={(e) =>
                        handleFilterChange("status", e.target.value)
                    }
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200 outline-none focus:border-indigo-500"
                >
                    <option value="">All Statuses</option>
                    <option value="PENDING">Pending</option>
                    <option value="RUNNING">Running</option>
                    <option value="COMPLETED">Completed</option>
                    <option value="FAILED">Failed</option>
                    <option value="CANCELLED">Cancelled</option>
                </select>

                <select
                    value={filters.priority ?? ""}
                    onChange={(e) =>
                        handleFilterChange("priority", e.target.value)
                    }
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200 outline-none focus:border-indigo-500"
                >
                    <option value="">All Priorities</option>
                    <option value="HIGH">High</option>
                    <option value="NORMAL">Normal</option>
                    <option value="LOW">Low</option>
                </select>

                <select
                    value={
                        filters.scheduled === undefined
                            ? ""
                            : String(filters.scheduled)
                    }
                    onChange={(e) =>
                        handleFilterChange("scheduled", e.target.value)
                    }
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200 outline-none focus:border-indigo-500"
                >
                    <option value="">All Schedules</option>
                    <option value="true">Scheduled</option>
                    <option value="false">Immediate</option>
                </select>

            </div>

            {/* Jobs Table */}
            <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/50">
                <table className="w-full min-w-[1000px] text-left">

                    <thead className="border-b border-slate-800 bg-slate-900">
                        <tr className="text-xs uppercase tracking-wider text-slate-400">
                            <th className="px-5 py-4">Job</th>
                            <th className="px-5 py-4">Status</th>
                            <th className="px-5 py-4">Priority</th>
                            <th className="px-5 py-4">Schedule</th>
                            <th className="px-5 py-4">Created</th>
                            <th className="px-5 py-4">Actions</th>
                        </tr>
                    </thead>

                    <tbody className="divide-y divide-slate-800">

                        {jobs.length === 0 ? (
                            <tr>
                                <td
                                    colSpan={6}
                                    className="px-5 py-12 text-center text-sm text-slate-500"
                                >
                                    No jobs found.
                                </td>
                            </tr>
                        ) : (
                            jobs.map((job) => {
                                const isBusy = busyJobId === job.id;

                                return (
                                    <tr
                                        key={job.id}
                                        onClick={() => onSelectJob(job)}
                                        className="cursor-pointer transition-colors hover:bg-slate-800/50"
                                    >

                                        {/* Job */}
                                        <td className="px-5 py-4">
                                            <p className="max-w-[220px] truncate text-sm font-medium text-slate-100">
                                                {job.title}
                                            </p>

                                            <p className="mt-1 font-mono text-xs text-slate-500">
                                                {job.id.slice(0, 12)}...
                                            </p>
                                        </td>

                                        {/* Status */}
                                        <td className="px-5 py-4">
                                            <StatusBadge status={job.status} />
                                        </td>

                                        {/* Priority */}
                                        <td className="px-5 py-4">
                                            <PriorityBadge priority={job.priority} />
                                        </td>

                                        {/* Schedule */}
                                        <td className="px-5 py-4 text-xs text-slate-400">
                                            {job.scheduledAt
                                                ? new Date(job.scheduledAt).toLocaleString()
                                                : "Immediate"}
                                        </td>

                                        {/* Created */}
                                        <td className="px-5 py-4 whitespace-nowrap text-xs text-slate-400">
                                            {new Date(job.createdAt).toLocaleString()}
                                        </td>

                                        {/* Actions */}
                                        <td className="px-5 py-4">
                                            <div className="flex items-center gap-2">

                                                {job.status === "FAILED" && (
                                                    <button
                                                        disabled={isBusy}
                                                        onClick={(e) => {
                                                            stopClick(e);
                                                            onRetry(job.id);
                                                        }}
                                                        className="rounded-md bg-indigo-500/10 px-2.5 py-1.5 text-xs font-medium text-indigo-400 hover:bg-indigo-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                                                    >
                                                        Retry
                                                    </button>
                                                )}

                                                {job.status === "PENDING" && (
                                                    <>
                                                        <button
                                                            disabled={isBusy}
                                                            onClick={(e) => {
                                                                stopClick(e);
                                                                onCancel(job.id);
                                                            }}
                                                            className="rounded-md bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-400 hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                                                        >
                                                            Cancel
                                                        </button>

                                                        <button
                                                            disabled={isBusy}
                                                            onClick={(e) => {
                                                                stopClick(e);
                                                                onDelete(job.id);
                                                            }}
                                                            className="rounded-md bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-400 hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                                                        >
                                                            Delete
                                                        </button>
                                                    </>
                                                )}

                                                <button
                                                    disabled={isBusy}
                                                    onClick={(e) => {
                                                        stopClick(e);
                                                        onSelectJob(job);
                                                    }}
                                                    className="rounded-md border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                                                >
                                                    Inspect
                                                </button>

                                            </div>
                                        </td>

                                    </tr>
                                );
                            })
                        )}

                    </tbody>
                </table>
            </div>

            {/* Pagination Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3">

                <p className="text-sm text-slate-400">
                    Page{" "}
                    <span className="font-semibold text-slate-200">
                        {pagination.page}
                    </span>{" "}
                    of{" "}
                    <span className="font-semibold text-slate-200">
                        {totalPages}
                    </span>
                </p>

                <div className="flex items-center gap-2">

                    <button
                        disabled={pagination.page <= 1}
                        onClick={() => onPageChange(pagination.page - 1)}
                        className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                        Prev
                    </button>

                    <button
                        disabled={pagination.page >= totalPages}
                        onClick={() => onPageChange(pagination.page + 1)}
                        className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                        Next
                    </button>

                </div>
            </div>

        </div>
    );
}
