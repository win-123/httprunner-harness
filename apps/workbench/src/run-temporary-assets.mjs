export async function cleanupRunTemporaryAssets(run, {
  unlinkFile,
  removeDirectory,
  onCleanupError = () => {},
} = {}) {
  for (const temporaryPath of run.cleanupPaths || []) {
    try {
      await unlinkFile(temporaryPath);
    } catch (error) {
      if (error.code !== "ENOENT") onCleanupError("file", error);
    }
  }
  for (const temporaryDirectory of run.cleanupDirectories || []) {
    try {
      await removeDirectory(temporaryDirectory, { recursive: true, force: true });
    } catch (error) {
      onCleanupError("directory", error);
    }
  }
}
