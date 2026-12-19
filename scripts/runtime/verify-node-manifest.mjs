import { verifySignedNodeRuntimeManifest } from "../../packages/httprunner-runtime/src/node-runtime.mjs";

const url = process.env.HTTPRUNNER_NODE_RUNTIME_MANIFEST_URL;
const publicKey = process.env.HTTPRUNNER_NODE_RUNTIME_MANIFEST_PUBLIC_KEY;
if (!url || !publicKey) throw new Error("Node runtime release verification requires its independent trust anchor and manifest URL.");
const parsed = new URL(url);
if (parsed.protocol !== "https:" || parsed.hostname !== "github.com" || parsed.username || parsed.password) {
  throw new Error("Node runtime manifest verification URL is not an approved GitHub HTTPS URL.");
}
const response = await fetch(parsed.href, { signal: AbortSignal.timeout(30_000) });
if (!response.ok || response.status !== 200) {
  throw new Error("Published Node runtime manifest could not be fetched from its immutable release URL.");
}
const finalUrl = new URL(response.url || parsed.href);
if (finalUrl.protocol !== "https:" ||
    !["github.com", "release-assets.githubusercontent.com"].includes(finalUrl.hostname)) {
  throw new Error("Published Node runtime manifest resolved to an untrusted download host.");
}
const envelope = await response.json();
const manifest = verifySignedNodeRuntimeManifest(envelope, publicKey);
console.log("Verified signed Node.js " + manifest.version + " manifest for " +
  Object.keys(manifest.artifacts).length + " supported targets.");
