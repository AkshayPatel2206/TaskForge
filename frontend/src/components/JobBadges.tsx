import type { JobPriority, JobStatus } from "../types/api";

interface statusBadgeProps {
    status: JobStatus;
}

interface PriorityBadgeProps {
    priority: JobPriority;
}

const statusStyles: Record<JobStatus, string> = {
    COMPLETED: "bg-emerald-500/10 text-emerald-400 border-emerald-500/20",
    RUNNING: "bg-indigo-500/10 text-indigo-400 border-indigo-500/20",
    PENDING: "bg-amber-500/10 text-amber-400 border-amber-500/20",
    FAILED: "bg-rose-500/10 text-rose-400 border-rose-500/20",
    CANCELLED: "bg-slate-500/10 text-slate-400 border-slate-500/20",
};

const priorityStyles: Record<JobPriority, string> = {
    HIGH: "bg-rose-500/10 text-rose-400 border-rose-500/20",
    NORMAL: "bg-slate-500/10 text-slate-400 border-slate-500/20",
    LOW: "bg-zinc-500/10 text-zinc-400 border-zinc-500/20",
};

export function StatusBadge({ status }: statusBadgeProps) {
    return (
        <span
            className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${statusStyles[status]}`}
        >
            {status}
        </span>
    )
}

export function PriorityBadge({ priority }: PriorityBadgeProps) {
    return (
        <span
            className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${priorityStyles[priority]}`}
        >
            {priority}
        </span>
    );
}