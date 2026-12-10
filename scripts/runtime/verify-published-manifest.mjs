import { verifySignedManifest } from "../../packages/httprunner-runtime/src/index.mjs";
import { validatePublicKey } from "./embed-public-key.mjs";

export const DEFAULT_MANIFEST_URL =
  "https://github.com/win-123/httprunner-harness/releases/download/httprunner-runtime-latest/manifest.json";

export async function verifyPublishedManifest({
  publicKeyPem = process.env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY,
  manifestUrl = process.env.HTTPRUNNER_RUNTIME_MANIFEST_URL || DEFAULT_MANIFEST_URL,
  fetchImpl = fetch,
} = {}) {
  const key = validatePublicKey(publicKeyPem);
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
  const manifest = verifySignedManifest(await response.json(), key);
  return {
    version: manifest.version,
    sourceCommit: manifest.sourceCommit,
    targets: Object.keys(manifest.artifacts).sort(),
  };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const result = await verifyPublishedManifest();
  console.log(`Published signed HttpRunner runtime verified: ${result.version} (${result.targets.length} targets).`);
}
