import type { JobMetrics } from "../types/api.ts";

interface MetricsGridProps {
    metrics: JobMetrics | null;
}

const cards = [
    {
        label: "Total Jobs",
        getValue: (m: JobMetrics) => m.jobs.totalJobs,
        color: "text-slate-100",
        getSubtext: () => "",
    },
    {
        label: "Pending",
        getValue: (m: JobMetrics) => m.jobs.pending,
        color: "text-amber-400",
        getSubtext: (m: JobMetrics) => `${m.queue.delayed} delayed`,
    },
    {
        label: "Running",
        getValue: (m: JobMetrics) => m.jobs.running,
        color: "text-indigo-400",
        getSubtext: (m: JobMetrics) => `${m.queue.active} active in Redis`,
    },
    {
        label: "Completed",
        getValue: (m: JobMetrics) => m.jobs.completed,
        color: "text-emerald-400",
        getSubtext: () => "",
    },
    {
        label: "Failed",
        getValue: (m: JobMetrics) => m.jobs.failed,
        color: "text-rose-400",
        getSubtext: (m: JobMetrics) => `${m.attempts.retryAttempts} retries`,
    },
    {
        label: "Queue Waiting",
        getValue: (m: JobMetrics) => m.queue.waiting,
        color: "text-sky-400",
        getSubtext: (m: JobMetrics) => `${m.jobs.cancelled} cancelled`,
    },
];
export default function MetricsGrid({ metrics }: MetricsGridProps) {
    if (!metrics) {
        return (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                {cards.map((card) => (
                    <div
                        key={card.label}
                        className="h-28 rounded-xl border border-slate-800 bg-slate-900/50 animate-pulse"
                    />
                ))}
            </div>
        );
    }

    return (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {cards.map((card) => {
                const value = card.getValue(metrics);
                const subtext = card.getSubtext(metrics);

                return (
                    <div
                        key={card.label}
                        className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 transition-colors hover:border-slate-700"
                    >
                        <p className="text-xs font-medium text-slate-400">
                            {card.label}
                        </p>

                        <p className={`mt-3 text-2xl font-bold ${card.color}`}>
                            {value.toLocaleString()}
                        </p>

                        {subtext && (
                            <p className="mt-2 text-xs text-slate-500">
                                {subtext}
                            </p>
                        )}
                    </div>
                );
            })}
        </div>
    );
}