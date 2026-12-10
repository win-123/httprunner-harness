import { verifySignedManifest } from "../../packages/httprunner-runtime/src/index.mjs";
import { validatePublicKeys } from "./embed-public-key.mjs";

export const DEFAULT_MANIFEST_URL =
  "https://github.com/win-123/httprunner-harness/releases/download/httprunner-runtime-latest/manifest.json";
const REQUIRED_TARGETS = [
  "darwin-arm64",
  "darwin-x64",
  "win32-arm64",
  "win32-x64",
];

export async function verifyPublishedManifest({
  publicKeyPem = process.env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEYS || process.env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY,
  manifestUrl = process.env.HTTPRUNNER_RUNTIME_MANIFEST_URL || DEFAULT_MANIFEST_URL,
  fetchImpl = fetch,
} = {}) {
  const keys = validatePublicKeys(publicKeyPem);
  let requested;
  try {
    requested = new URL(manifestUrl);
  } catch {
    throw new Error("Runtime manifest URL must be a valid HTTPS URL.");
  }
  if (requested.protocol !== "https:") {
    throw new Error("Runtime manifest URL must use HTTPS.");
  }

  const response = await fetchImpl(requested.href, {
    redirect: "follow",
    signal: AbortSignal.timeout(30000),
    headers: { accept: "application/json" },
  });
  if (!response.ok || !response.url || new URL(response.url).protocol !== "https:") {
    throw new Error(`Published runtime manifest request failed (HTTP ${response.status}).`);
  }
  const manifest = verifySignedManifest(await response.json(), keys);
  if (manifest.engine !== "HttpRunner") {
    throw new Error("Published runtime manifest does not identify the HttpRunner engine.");
  }
  const targets = Object.keys(manifest.artifacts).sort();
  if (targets.length !== REQUIRED_TARGETS.length ||
      targets.some((target, index) => target !== REQUIRED_TARGETS[index])) {
    throw new Error("Published runtime manifest must contain all four supported platform artifacts.");
  }
  return {
    version: manifest.version,
    sourceCommit: manifest.sourceCommit,
    targets,
  };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const result = await verifyPublishedManifest();
  console.log(`Published signed HttpRunner runtime verified: ${result.version} (${result.targets.length} targets).`);
}
