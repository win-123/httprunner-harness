import crypto from "node:crypto";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const VERSION = process.env.HTTPRUNNER_NODE_RUNTIME_VERSION || "24.22.3";
const DIST = path.resolve(process.env.HTTPRUNNER_NODE_RUNTIME_DIST || "dist");
const PRIVATE_KEY = process.env.HTTPRUNNER_NODE_RUNTIME_MANIFEST_PRIVATE_KEY;
const FETCH_TIMEOUT_MS = 120_000;
const TARGETS = Object.freeze({
  "darwin-arm64": "node-v" + VERSION + "-darwin-arm64.tar.gz",
  "darwin-x64": "node-v" + VERSION + "-darwin-x64.tar.gz",
  "win32-arm64": "node-v" + VERSION + "-win-arm64.zip",
  "win32-x64": "node-v" + VERSION + "-win-x64.zip",
});

function requireVersion(value) {
  if (typeof value !== "string" || !/^24\.22\.3$/.test(value)) {
    throw new Error("Managed Node release must be the explicitly approved 24.22.3 version.");
  }
  return value;
}

function parseChecksums(text) {
  const checksums = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/.exec(line.trim());
    if (match) checksums.set(match[2], match[1]);
  }
  return checksums;
}

async function fetchBytes(url, fetchImpl) {
  const response = await fetchImpl(url, {
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response || response.status !== 200 || !response.ok) {
    await response?.body?.cancel?.().catch(() => {});
    throw new Error("Node.js official release download failed: " + url + " (HTTP " + (response?.status ?? "unknown") + ").");
  }
  if (response.url && response.url !== url) {
    await response.body?.cancel?.().catch(() => {});
    throw new Error("Node.js official release download redirected unexpectedly.");
  }
  return Buffer.from(await response.arrayBuffer());
}

export async function createNodeRuntimeManifest({
  version = VERSION,
  privateKeyPem = PRIVATE_KEY,
  fetchImpl = globalThis.fetch,
  outputDir = DIST,
} = {}) {
  requireVersion(version);
  if (typeof privateKeyPem !== "string" || !privateKeyPem.trim()) {
    throw new Error("Node runtime manifest signing private key is required.");
  }
  if (typeof fetchImpl !== "function") throw new Error("Node runtime manifest fetch implementation is unavailable.");

  const baseUrl = "https://nodejs.org/dist/v" + version + "/";
  const [indexBytes, sumsBytes] = await Promise.all([
    fetchBytes("https://nodejs.org/dist/index.json", fetchImpl),
    fetchBytes(baseUrl + "SHASUMS256.txt", fetchImpl),
  ]);
  let releases;
  try { releases = JSON.parse(indexBytes.toString("utf8")); }
  catch { throw new Error("Node.js official release index is invalid JSON."); }
  const release = Array.isArray(releases) && releases.find(item => item?.version === "v" + version);
  if (!release || typeof release.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(release.date)) {
    throw new Error("The pinned Node.js version is missing from the official release index.");
  }
  const checksums = parseChecksums(sumsBytes.toString("utf8"));
  const artifacts = {};

  for (const [target, fileName] of Object.entries(TARGETS)) {
    const expectedHash = checksums.get(fileName);
    if (!expectedHash) throw new Error("Official SHASUMS256.txt does not contain " + fileName + ".");
    const archive = await fetchBytes(baseUrl + fileName, fetchImpl);
    if (archive.length < 1024 * 1024 || archive.length > 512 * 1024 * 1024) {
      throw new Error("Official Node.js archive has an unsupported size: " + fileName + ".");
    }
    const actualHash = crypto.createHash("sha256").update(archive).digest("hex");
    if (actualHash !== expectedHash) throw new Error("Official Node.js archive checksum mismatch: " + fileName + ".");
    artifacts[target] = {
      url: baseUrl + fileName,
      fileName,
      sha256: actualHash,
      size: archive.length,
    };
  }

  const manifest = {
    schemaVersion: 1,
    product: "httprunner-harness",
    runtime: "Node.js",
    version,
    releaseDate: release.date,
    artifacts,
  };
  const key = crypto.createPrivateKey(privateKeyPem.replace(/\\n/g, "\n"));
  if (key.asymmetricKeyType !== "ed25519") throw new Error("Node runtime manifest signing key must be Ed25519.");
  const payload = Buffer.from(JSON.stringify(manifest), "utf8");
  const envelope = {
    payload: payload.toString("base64"),
    signature: crypto.sign(null, payload, key).toString("base64"),
  };

  await mkdir(outputDir, { recursive: true });
  const output = path.join(outputDir, "node-manifest.json");
  await writeFile(output, JSON.stringify(envelope, null, 2) + "\n", { mode: 0o600 });
  const info = await stat(output);
  if (!info.isFile() || info.size === 0) throw new Error("Signed Node runtime manifest was not written.");
  return { output, manifest, envelope };
}

if (process.argv[1] && import.meta.url === new URL("file://" + path.resolve(process.argv[1])).href) {
  const result = await createNodeRuntimeManifest();
  console.log("Signed official Node.js " + result.manifest.version + " manifest for " +
    Object.keys(result.manifest.artifacts).length + " targets: " + result.output);
}
