export async function processTask(
    payload: unknown
): Promise<{ message: string }> {
    await new Promise((resolve) => setTimeout(resolve, 3000));

    return {
        message: "Job processed successfully",
    };
}