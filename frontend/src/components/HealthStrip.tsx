import type { ReadyHealth } from "../types/api";

interface HealthStripProps {
    health: ReadyHealth | null;
    isLoading: boolean;
}

const checks = [
    {
        key: "database",
        label: "Database",
        active: "connected",
        inactive: "disconnected",
    },
    {
        key: "redis",
        label: "Redis",
        active: "connected",
        inactive: "disconnected",
    },
    {
        key: "worker",
        label: "Worker",
        active: "running",
        inactive: "stopped",
    },
    {
        key: "outboxPublisher",
        label: "Outbox Publisher",
        active: "running",
        inactive: "stopped",
    },
] as const;


export default function HealthStrip({
    health,
    isLoading,
}: HealthStripProps) {
    if (isLoading && !health) {
        return (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {checks.map((check) => (
                    <div
                        key={check.key}
                        className="h-20 rounded-xl border border-slate-800 bg-slate-900/50 animate-pulse"
                    />
                ))}
            </div>
        );
    }

    if (!health) {
        return (
            <div className="rounded-xl border border-rose-500/20 bg-rose-500/5 p-4">
                <span className="text-sm text-rose-400">
                    Health information unavailable
                </span>
            </div>
        );
    }

    const isReady = health.success || health.status === "ready";

    return (
        <div className="space-y-3">
            <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-200">
                    System Health
                </h2>

                <span
                    className={`rounded-full border px-3 py-1 text-xs font-semibold ${isReady
                            ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20"
                            : "bg-rose-500/10 text-rose-400 border-rose-500/20"
                        }`}
                >
                    {isReady ? "READY" : "NOT READY"}
                </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {checks.map((check) => {
                    const value = health.checks[check.key] || check.inactive;
                    const isHealthy = value === check.active;

                    return (
                        <div
                            key={check.key}
                            className="rounded-xl border border-slate-800 bg-slate-900/50 p-4"
                        >
                            <p className="text-xs text-slate-400 mb-3">
                                {check.label}
                            </p>

                            <span
                                className={`inline-flex items-center gap-2 rounded-full px-2.5 py-1 text-xs font-medium ${isHealthy
                                        ? "bg-emerald-500/10 text-emerald-400"
                                        : "bg-rose-500/10 text-rose-400"
                                    }`}
                            >
                                <span
                                    className={`h-1.5 w-1.5 rounded-full ${isHealthy
                                            ? "bg-emerald-400"
                                            : "bg-rose-400"
                                        }`}
                                />

                                {value}
                            </span>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
