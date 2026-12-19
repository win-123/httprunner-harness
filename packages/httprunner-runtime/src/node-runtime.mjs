import crypto from "node:crypto";

const SUPPORTED_TARGETS = Object.freeze(["darwin-arm64", "darwin-x64", "win32-arm64", "win32-x64"]);
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parseVersion(value) {
  if (typeof value !== "string" || !VERSION.test(value)) {
    throw new Error("Node runtime version must use a supported stable release.");
  }
  const [major, minor, patch] = value.split(".").map(Number);
  if (major === 25) {
    throw new Error("Node.js 25 is not supported by the Agent SDK runtime.");
  }
  if (major === 24 && (minor < 22 || (minor === 22 && patch < 3))) {
    throw new Error("Node runtime must satisfy ^24.22.3 or >=26.13.1.");
  }
  if (major === 26 && (minor < 13 || (minor === 13 && patch < 1))) {
    throw new Error("Node runtime must satisfy ^24.22.3 or >=26.13.1.");
  }
  if (major !== 24 && major < 26) throw new Error("Node runtime must satisfy ^24.22.3 or >=26.13.1.");
  return { major, minor, patch };
}

function expectedArchive(target, version) {
  const platform = target.startsWith("win32-") ? "win" : "darwin";
  const arch = target.endsWith("-arm64") ? "arm64" : "x64";
  const extension = platform === "win" ? "zip" : "tar.gz";
  return `node-v${version}-${platform}-${arch}.${extension}`;
}

function decodeBase64(value, label) {
  if (typeof value !== "string" || !value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new Error(`Invalid Node runtime manifest ${label} encoding.`);
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) throw new Error(`Malformed Node runtime manifest ${label}.`);
  return bytes;
}

export function validateNodeRuntimeManifest(manifest) {
  if (!manifest || manifest.schemaVersion !== 1 ||
      manifest.product !== "httprunner-harness" || manifest.runtime !== "Node.js" ||
      typeof manifest.version !== "string" || typeof manifest.releaseDate !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(manifest.releaseDate) ||
      !manifest.artifacts || typeof manifest.artifacts !== "object" || Array.isArray(manifest.artifacts)) {
    throw new Error("Invalid managed Node runtime manifest.");
  }
  parseVersion(manifest.version);
  const targets = Object.keys(manifest.artifacts).sort();
  if (targets.length !== SUPPORTED_TARGETS.length ||
      targets.some((target, index) => target !== SUPPORTED_TARGETS[index])) {
    throw new Error("Managed Node runtime manifest must contain exactly the four supported targets.");
  }
  for (const target of SUPPORTED_TARGETS) {
    const artifact = manifest.artifacts[target];
    if (!artifact || typeof artifact.url !== "string" ||
        typeof artifact.sha256 !== "string" || !SHA256.test(artifact.sha256) ||
        !Number.isSafeInteger(artifact.size) || artifact.size < 1024 * 1024 ||
        artifact.size > MAX_ARCHIVE_BYTES ||
        artifact.fileName !== expectedArchive(target, manifest.version)) {
      throw new Error(`Invalid managed Node runtime artifact for ${target}.`);
    }
    let url;
    try { url = new URL(artifact.url); } catch { throw new Error(`Invalid managed Node runtime URL for ${target}.`); }
    if (url.protocol !== "https:" || url.hostname !== "nodejs.org" ||
        url.username || url.password || url.port ||
        url.pathname !== `/dist/v${manifest.version}/${artifact.fileName}` ||
        url.search || url.hash) {
      throw new Error(`Untrusted managed Node runtime URL for ${target}.`);
    }
  }
  return manifest;
}

/**
 * Verifies a detached Ed25519 signature over the exact UTF-8 manifest payload.
 * The caller must supply the Node-runtime trust anchor; HttpRunner's Python
 * runtime trust anchor is deliberately not imported or consulted here.
 */
export function verifySignedNodeRuntimeManifest(envelope, nodeRuntimePublicKey) {
  if (typeof nodeRuntimePublicKey !== "string" ||
      !nodeRuntimePublicKey.includes("BEGIN PUBLIC KEY")) {
    throw new Error("Node runtime signing public key is not configured.");
  }
  const payload = decodeBase64(envelope?.payload, "payload");
  const signature = decodeBase64(envelope?.signature, "signature");
  let verified = false;
  try { verified = crypto.verify(null, payload, nodeRuntimePublicKey, signature); }
  catch { throw new Error("Node runtime signing public key is invalid."); }
  if (!verified) throw new Error("Node runtime manifest signature verification failed.");
  let manifest;
  try { manifest = JSON.parse(payload.toString("utf8")); }
  catch { throw new Error("Signed Node runtime manifest contains invalid JSON."); }
  return validateNodeRuntimeManifest(manifest);
}

export function getNodeRuntimeArtifact(platform, arch, manifest) {
  validateNodeRuntimeManifest(manifest);
  const target = `${platform}-${arch}`;
  const artifact = manifest.artifacts[target];
  if (!artifact) throw new Error(`No managed Node runtime published for ${target}.`);
  return { target, version: manifest.version, ...artifact };
}

export function isSupportedAgentNodeVersion(version) {
  try { parseVersion(version); return true; } catch { return false; }
}
