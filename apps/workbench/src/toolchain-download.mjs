import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_LOCK = fileURLToPath(new URL("../toolchain.lock.json", import.meta.url));
const ALLOWED_HOSTS = new Set(["go.dev", "dl.google.com"]);
const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function assertHttpsUrl(value) {
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error("Invalid toolchain download URL."); }
  if (parsed.protocol !== "https:" || !ALLOWED_HOSTS.has(parsed.hostname) ||
      parsed.username || parsed.password || parsed.port) {
    throw new Error("Toolchain download URL is outside the approved HTTPS hosts.");
  }
  return parsed;
}

export async function readToolchainLock(lockPath = DEFAULT_LOCK) {
  const lock = JSON.parse(await readFile(lockPath, "utf8"));
  if (lock.schemaVersion !== 1 || !lock.tools || typeof lock.tools !== "object") {
    throw new Error("Unsupported toolchain lock schema.");
  }
  return lock;
}

export async function resolveLockedToolchainArtifact(name, runtime, { lockPath = DEFAULT_LOCK } = {}) {
  const lock = await readToolchainLock(lockPath);
  const tool = lock.tools[name];
  if (!tool) throw new Error(`Unsupported managed toolchain: ${name}`);
  if (tool.status === "pending") {
    throw new Error(`${name} toolchain is not ready: ${tool.reason || "no approved binary release is pinned"}`);
  }
  const artifact = tool.targets?.[runtime];
  if (!artifact) throw new Error(`No pinned ${name} toolchain is available for ${runtime}.`);
  if (typeof tool.version !== "string" || !tool.version.trim() ||
      typeof artifact.file !== "string" || artifact.file !== path.posix.basename(artifact.file) ||
      !/^[A-Za-z0-9._-]+$/.test(artifact.file) ||
      !["tar.gz", "zip"].includes(artifact.archive) ||
      !/^[a-f0-9]{64}$/.test(artifact.sha256 || "")) {
    throw new Error("Invalid pinned toolchain artifact metadata.");
  }
  const url = assertHttpsUrl(artifact.url);
  if (path.posix.basename(url.pathname) !== artifact.file) {
    throw new Error("Pinned toolchain filename does not match its download URL.");
  }
  return Object.freeze({
    name, runtime, version: tool.version, file: artifact.file,
    archive: artifact.archive, sha256: artifact.sha256,
    url: url.href,
  });
}

async function readBoundedBody(response, maxBytes, signal) {
  if (!response.body?.getReader) {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > maxBytes) throw new Error("Toolchain archive exceeds the configured size limit.");
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      if (signal?.aborted) throw new Error("Toolchain download cancelled.");
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("Toolchain archive exceeds the configured size limit.");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

async function fetchPinnedArchive(url, fetchImpl, signal) {
  let current = assertHttpsUrl(url);
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    if (signal?.aborted) throw new Error("Toolchain download cancelled.");
    const response = await fetchImpl(current.href, { signal, redirect: "manual" });
    if (!REDIRECT_STATUSES.has(response.status)) return response;
    if (redirects === 3) throw new Error("Toolchain download exceeded the redirect limit.");
    const location = response.headers?.get?.("location");
    if (!location) throw new Error("Toolchain download redirect omitted its location.");
    current = assertHttpsUrl(new URL(location, current).href);
  }
  throw new Error("Toolchain download redirect limit exceeded.");
}

export async function downloadLockedToolchain(name, runtime, {
  cacheRoot,
  lockPath = DEFAULT_LOCK,
  fetchImpl = globalThis.fetch,
  signal,
  maxBytes = MAX_ARCHIVE_BYTES,
} = {}) {
  if (typeof cacheRoot !== "string" || !cacheRoot) {
    throw new Error("Application-managed toolchain cache path is required.");
  }
  if (typeof fetchImpl !== "function") throw new Error("A Fetch-compatible downloader is required.");
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024 || maxBytes > MAX_ARCHIVE_BYTES) {
    throw new Error("Invalid toolchain archive size limit.");
  }
  const artifact = await resolveLockedToolchainArtifact(name, runtime, { lockPath });
  const parent = path.join(cacheRoot, "downloads", artifact.runtime, artifact.name, artifact.version);
  await mkdir(parent, { recursive: true });
  const destination = path.join(parent, artifact.file);

  try {
    const cached = await readFile(destination);
    const digest = createHash("sha256").update(cached).digest("hex");
    if (digest === artifact.sha256) return { ...artifact, path: destination, cached: true, size: cached.length };
    await rm(destination, { force: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const response = await fetchPinnedArchive(artifact.url, fetchImpl, signal);
  if (!response.ok) throw new Error(`Toolchain download failed with HTTP ${response.status}.`);
  const declaredLength = Number(response.headers?.get?.("content-length") || 0);
  if (declaredLength > maxBytes) throw new Error("Toolchain archive exceeds the configured size limit.");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (signal?.aborted) throw new Error("Toolchain download cancelled.");
  if (!bytes.length || bytes.length > maxBytes) throw new Error("Toolchain archive is empty or exceeds the configured size limit.");
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== artifact.sha256) throw new Error("Toolchain archive SHA-256 verification failed.");

  const staging = await mkdtemp(path.join(parent, ".partial-"));
  try {
    const stagedFile = path.join(staging, artifact.file);
    await writeFile(stagedFile, bytes, { flag: "wx", mode: 0o600 });
    if (signal?.aborted) throw new Error("Toolchain download cancelled.");
    await rename(stagedFile, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return { ...artifact, path: destination, cached: false, size: bytes.length };
}
