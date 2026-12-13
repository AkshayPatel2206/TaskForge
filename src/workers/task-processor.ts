
export async function processTask(
    payload: unknown,
    signal?: AbortSignal
): Promise<{ message: string }> {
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
        }, 35000);

        if (signal?.aborted) {
            onAbort();
            return;
        }

        signal?.addEventListener("abort", onAbort, { once: true });
    });

    return {
        message: "Job processed successfully",
    };
}
