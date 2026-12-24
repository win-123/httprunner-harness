import path from "node:path";
import { installVerifiedNodeRuntime } from "../../../packages/httprunner-runtime/src/node-runtime-installer.mjs";
import {
  BUILT_IN_NODE_RUNTIME_MANIFEST_URL,
  BUILT_IN_NODE_RUNTIME_PUBLIC_KEY,
} from "../../../packages/httprunner-runtime/src/trust-anchor.mjs";
import { verifySignedNodeRuntimeManifest } from "../../../packages/httprunner-runtime/src/node-runtime.mjs";

const RELEASE_HOSTS = new Set(["github.com", "release-assets.githubusercontent.com"]);
const RELEASE_PATH = /^\/win-123\/httprunner-harness\/releases\/download\/[A-Za-z0-9._-]+\/node-manifest\.json$/;

function validateManifestUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error("Managed Node runtime manifest URL is not configured or is invalid."); }
  if (url.protocol !== "https:" || url.hostname !== "github.com" || url.username || url.password ||
      url.port || url.search || url.hash || !RELEASE_PATH.test(url.pathname)) {
    throw new Error("Managed Node runtime manifest URL is outside the approved HttpRunner Harness release path.");
  }
  return url;
}

/**
 * First-launch bootstrap for the application-managed Node.js runtime.
 * The release metadata is authenticated before the installer is allowed to
 * download any platform archive.
 */
export async function prepareManagedNodeRuntime({
  appDataDir,
  publicKeyPem = BUILT_IN_NODE_RUNTIME_PUBLIC_KEY,
  manifestUrl = BUILT_IN_NODE_RUNTIME_MANIFEST_URL,
  platform = process.platform,
  arch = process.arch,
  fetchImpl = globalThis.fetch,
  installImpl = installVerifiedNodeRuntime,
  onProgress = () => {},
} = {}) {
  if (typeof appDataDir !== "string" || !path.isAbsolute(appDataDir)) {
    throw new Error("Managed Node runtime requires an absolute application data directory.");
  }
  if (typeof publicKeyPem !== "string" || !publicKeyPem.includes("BEGIN PUBLIC KEY")) {
    throw new Error("The packaged Node runtime trust anchor is missing. Rebuild the application with a signed Node manifest.");
  }
  if (typeof fetchImpl !== "function" || typeof installImpl !== "function") {
    throw new TypeError("Managed Node runtime bootstrap dependencies are invalid.");
  }
  const url = validateManifestUrl(manifestUrl);
  const response = await fetchImpl(url.href, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response?.ok || response.status !== 200) {
    await response?.body?.cancel?.().catch(() => {});
    throw new Error("The signed Node runtime manifest could not be downloaded (HTTP " + (response?.status ?? "unknown") + ").");
  }
  const finalUrl = new URL(response.url || url.href);
  if (finalUrl.protocol !== "https:" || !RELEASE_HOSTS.has(finalUrl.hostname) ||
      (finalUrl.hostname === "github.com" && finalUrl.pathname !== url.pathname)) {
    await response.body?.cancel?.().catch(() => {});
    throw new Error("The Node runtime manifest download resolved to an untrusted release host.");
  }
  let envelope;
  try { envelope = await response.json(); }
  catch { throw new Error("The downloaded Node runtime manifest is not valid JSON."); }
  const manifest = verifySignedNodeRuntimeManifest(envelope, publicKeyPem);
  const installed = await installImpl({
    appDataDir,
    manifestEnvelope: envelope,
    publicKeyPem,
    platform,
    arch,
    fetchImpl,
    onProgress,
  });
  if (!installed || typeof installed.executablePath !== "string" || !path.isAbsolute(installed.executablePath) ||
      installed.version !== manifest.version || typeof installed.target !== "string") {
    throw new Error("Managed Node runtime installer returned an invalid verified runtime.");
  }
  return { ...installed, manifestVersion: manifest.version };
}
