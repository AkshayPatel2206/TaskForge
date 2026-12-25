
interface TaskPayload {
    type?: string;
    durationMs?: number;
    shouldFail?: boolean;
    url?: string;
}

export async function processTask(
    payload: unknown,
    signal?: AbortSignal
): Promise<{ message: string }> {
    const taskPayload =
        payload && typeof payload === "object"
            ? (payload as TaskPayload)
            : {};

    if (signal?.aborted) {
        throw signal.reason instanceof Error
            ? signal.reason
            : new Error("Task processing aborted");
    }

    // Webhook task
    if (taskPayload.type === "webhook") {
        if (!taskPayload.url) {
            throw new Error("Webhook URL is required");
        }

        const response = await fetch(taskPayload.url, {
            signal,
        });

        if (!response.ok) {
            throw new Error(`Webhook failed with status ${response.status}`);
        }

        return {
            message: "Webhook executed successfully",
        };
    }

    // Configurable task duration
    const durationMs = taskPayload.durationMs ?? 1000;

    await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
        };

        const onAbort = () => {
            cleanup();
            reject(
                signal?.reason instanceof Error
                    ? signal.reason
                    : new Error("Task processing aborted")
            );
        };

        const timer = setTimeout(() => {
            cleanup();
            resolve();
        }, durationMs);

        if (signal?.aborted) {
            onAbort();
            return;
        }

        signal?.addEventListener("abort", onAbort, { once: true });
    });

    // Intentional failure for testing
    if (taskPayload.shouldFail) {
        throw new Error("Task failed intentionally");
    }

    return {
        message: "Job processed successfully",
    };
}
