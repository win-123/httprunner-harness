export async function executeRunCommandLifecycle({ execute, afterExecute, onSuccess, onFailure }) {
  try {
    const result = await execute();
    if (result?.status === "succeeded" && typeof afterExecute === "function") {
      await afterExecute(result);
    }
    await onSuccess(result);
    return { status: "succeeded", result };
  } catch (error) {
    await onFailure(error);
    return { status: "failed", error };
  }
}
