export function assertRunAdmission(activeRunId) {
  if (!activeRunId) return;
  const error = new Error("A run is already active. Stop it before starting another.");
  error.code = "RUN_ALREADY_ACTIVE";
  error.statusCode = 409;
  throw error;
}
