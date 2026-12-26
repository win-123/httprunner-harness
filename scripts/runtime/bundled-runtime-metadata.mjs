export function serializeBundledHttpRunnerMetadata(metadata) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new TypeError("Bundled HttpRunner metadata must be an object.");
  }
  return JSON.stringify(metadata, null, 2) + "\n";
}
