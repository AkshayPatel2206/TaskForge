import { useEffect, useState, type FormEvent } from "react";
import { AlertCircle, Loader2, Sparkles, X } from "lucide-react";
import { ApiError, jobsApi } from "../lib/api";
import type { JobPriority } from "../types/api";

interface CreateJobModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (message: string) => Promise<void> | void;
}

const PAYLOAD_PRESETS: Record<string, string> = {
  standard: JSON.stringify({ durationMs: 1000, task: "demo" }, null, 2),
  webhook: JSON.stringify(
    { type: "webhook", url: "https://httpbin.org/post" },
    null,
    2
  ),
  fail: JSON.stringify({ shouldFail: true, durationMs: 200 }, null, 2),
  timeout: JSON.stringify({ durationMs: 35000 }, null, 2),
};

export default function CreateJobModal({
  isOpen,
  onClose,
  onCreated,
}: CreateJobModalProps) {
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<JobPriority>("NORMAL");
  const [delaySeconds, setDelaySeconds] = useState("0");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [payloadText, setPayloadText] = useState(PAYLOAD_PRESETS.standard);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("Title is required.");
      return;
    }

    const parsedDelay = Number(delaySeconds || 0);
    if (!Number.isInteger(parsedDelay) || parsedDelay < 0 || parsedDelay > 604800) {
      setError("Delay must be an integer between 0 and 604800 seconds.");
      return;
    }

    const trimmedKey = idempotencyKey.trim();
    if (trimmedKey.length > 255) {
      setError("Idempotency-Key must be at most 255 characters.");
      return;
    }

    let parsedPayload: unknown = undefined;
    if (payloadText.trim()) {
      try {
        parsedPayload = JSON.parse(payloadText);
      } catch {
        setError("Payload must be valid JSON.");
        return;
      }
    }

    setIsSubmitting(true);

    try {
      const response = await jobsApi.create({
        title: trimmedTitle,
        priority,
        delaySeconds: parsedDelay,
        ...(parsedPayload !== undefined ? { payload: parsedPayload } : {}),
        ...(trimmedKey ? { idempotencyKey: trimmedKey } : {}),
      });

      const noticeMessage = response.isIdempotentReplay
        ? `Idempotent replay: returned existing job "${response.data.title}".`
        : `Job "${response.data.title}" queued successfully.`;

      setTitle("");
      setPriority("NORMAL");
      setDelaySeconds("0");
      setIdempotencyKey("");
      setPayloadText(PAYLOAD_PRESETS.standard);

      await onCreated(noticeMessage);
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        const fieldDetail = err.errors?.map((e) => e.message).join(", ");
        setError(fieldDetail ? `${err.message}: ${fieldDetail}` : err.message);
      } else {
        setError("Unable to create job. Is the API server running?");
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl space-y-5"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Create Background Job
            </h2>
            <p className="mt-0.5 font-mono text-xs text-slate-400">
              POST /api/jobs
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Error */}
        {error && (
          <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4 text-xs" noValidate>
          <div className="space-y-1.5">
            <label htmlFor="job-title" className="block font-medium text-slate-300">
              Job Title
            </label>
            <input
              id="job-title"
              type="text"
              maxLength={200}
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Dispatch Invoice Webhook"
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="job-priority" className="block font-medium text-slate-300">
                Priority
              </label>
              <select
                id="job-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value as JobPriority)}
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
              >
                <option value="HIGH">HIGH (1)</option>
                <option value="NORMAL">NORMAL (5)</option>
                <option value="LOW">LOW (10)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="job-delay" className="block font-medium text-slate-300">
                Delay (seconds)
              </label>
              <input
                id="job-delay"
                type="number"
                min={0}
                max={604800}
                value={delaySeconds}
                onChange={(e) => setDelaySeconds(e.target.value)}
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor="job-idempotency" className="font-medium text-slate-300">
                Idempotency-Key <span className="text-slate-500">(optional)</span>
              </label>
              <button
                type="button"
                onClick={() =>
                  setIdempotencyKey(`idem-${Math.random().toString(36).slice(2, 10)}`)
                }
                className="inline-flex items-center gap-1 text-indigo-400 hover:text-indigo-300"
              >
                <Sparkles className="h-3 w-3" />
                Generate
              </button>
            </div>
            <input
              id="job-idempotency"
              type="text"
              maxLength={255}
              value={idempotencyKey}
              onChange={(e) => setIdempotencyKey(e.target.value)}
              placeholder="e.g. order-4021-receipt"
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="job-payload" className="font-medium text-slate-300">
                Payload (JSON)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPayloadText(PAYLOAD_PRESETS.standard)}
                  className="text-slate-400 hover:text-indigo-400"
                >
                  Standard
                </button>
                <button
                  type="button"
                  onClick={() => setPayloadText(PAYLOAD_PRESETS.webhook)}
                  className="text-slate-400 hover:text-indigo-400"
                >
                  Webhook
                </button>
                <button
                  type="button"
                  onClick={() => setPayloadText(PAYLOAD_PRESETS.fail)}
                  className="text-slate-400 hover:text-rose-400"
                >
                  Fail Test
                </button>
                <button
                  type="button"
                  onClick={() => setPayloadText(PAYLOAD_PRESETS.timeout)}
                  className="text-slate-400 hover:text-amber-400"
                >
                  Timeout (35s)
                </button>
              </div>
            </div>
            <textarea
              id="job-payload"
              rows={5}
              value={payloadText}
              onChange={(e) => setPayloadText(e.target.value)}
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-slate-800 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-500 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-400 disabled:opacity-60 disabled:cursor-not-allowed transition"
            >
              {isSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Enqueue Job
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
