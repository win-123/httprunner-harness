import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { lstat, mkdir, realpath, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;
const MAX_REDIRECTS = 5;

function validateRelativePath(value) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) {
    throw new TypeError("Download outputPath must be a non-empty workspace-relative path.");
  }
  const normalized = value.replace(/\\/g, "/");
  const parts = normalized.split("/");
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)
    || parts.some(part => !part || part === "." || part === "..")) {
    throw new Error("Download outputPath must not be absolute or contain traversal segments.");
  }
  return parts;
}

function validateUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new TypeError("Download url must be a valid absolute URL."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Download URL must use HTTP(S) and must not contain embedded credentials.");
  }
  return url;
}

async function resolveOutputPath(workspaceRoot, relativePath) {
  const root = await realpath(workspaceRoot);
  const parts = validateRelativePath(relativePath);
  const parent = path.resolve(root, ...parts.slice(0, -1));
  await mkdir(parent, { recursive: true });
  const parentReal = await realpath(parent);
  if (parentReal !== root && !parentReal.startsWith(root + path.sep)) {
    throw new Error("Download output directory resolves outside the workspace.");
  }
  const output = path.join(parentReal, parts.at(-1));
  try {
    const existing = await lstat(output);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error("Download destination exists and is not a regular file.");
    }
    throw new Error("Download destination already exists; refusing to overwrite it.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return { root, parentReal, output };
}

async function fetchWithoutCrossOriginRedirects(initialUrl, options) {
  let current = initialUrl;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const response = await fetch(current, { ...options, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => {});
    if (!location) throw new Error("Download redirect response is missing Location.");
    if (redirects === MAX_REDIRECTS) throw new Error("Download exceeded the redirect limit.");
    const next = validateUrl(new URL(location, current).href);
    if (next.origin !== initialUrl.origin) throw new Error("Cross-origin download redirects are not allowed.");
    current = next;
  }
  throw new Error("Download exceeded the redirect limit.");
}

export async function downloadWorkflowArtifact({
  workspaceRoot, url, outputPath, headers = {}, expectedSha256,
  maxBytes = DEFAULT_MAX_BYTES, signal, timeoutMs = 30_000,
}) {
  if (!workspaceRoot) throw new TypeError("A workspace root is required for workflow downloads.");
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) throw new TypeError("Download headers must be an object.");
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > DEFAULT_MAX_BYTES) {
    throw new RangeError("Download maxBytes must be between 1 byte and 100 MiB.");
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5 * 60_000) {
    throw new RangeError("Download timeoutMs must be between 1 ms and 5 minutes.");
  }
  if (expectedSha256 !== undefined && (typeof expectedSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(expectedSha256))) {
    throw new TypeError("expectedSha256 must be a 64-character hexadecimal SHA-256 digest.");
  }
  const targetUrl = validateUrl(url);
  const safeHeaders = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value !== "string" || /[\\r\\n]/.test(value)) throw new TypeError("Download header values must be safe strings.");
    safeHeaders.set(name, value);
  }
  if (signal?.aborted) throw signal.reason || new Error("Download cancelled.");
  const { output, parentReal } = await resolveOutputPath(workspaceRoot, outputPath);
  const temp = path.join(parentReal, "." + path.basename(output) + "." + randomUUID() + ".part");
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  let committed = false;
  try {
    const response = await fetchWithoutCrossOriginRedirects(targetUrl, { method: "GET", headers: safeHeaders, signal: requestSignal });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error("Download failed with HTTP status " + response.status + ".");
    }
    const declaredLength = response.headers.get("content-length");
    if (declaredLength !== null && (!/^\\d+$/.test(declaredLength) || Number(declaredLength) > maxBytes)) {
      await response.body?.cancel().catch(() => {});
      throw new Error("Download Content-Length is invalid or exceeds the configured size limit.");
    }
    if (!response.body) throw new Error("Download response did not contain a readable body.");
    const hash = createHash("sha256");
    let bytes = 0;
    const meter = new Transform({
      transform(chunk, encoding, callback) {
        bytes += chunk.length;
        if (bytes > maxBytes) return callback(new Error("Download exceeded the configured size limit."));
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(temp, { flags: "wx", mode: 0o600 }), { signal: requestSignal });
    if (declaredLength !== null && bytes !== Number(declaredLength)) {
      throw new Error("Downloaded byte count does not match Content-Length.");
    }
    const sha256 = hash.digest("hex");
    if (expectedSha256 && sha256.toLowerCase() !== expectedSha256.toLowerCase()) {
      throw new Error("Downloaded file SHA-256 does not match expectedSha256.");
    }
    const parentCheck = await realpath(path.dirname(output));
    if (parentCheck !== parentReal) throw new Error("Download destination directory changed during transfer.");
    try {
      await lstat(output);
      throw new Error("Download destination appeared during transfer; refusing to overwrite it.");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const { rename } = await import("node:fs/promises");
    await rename(temp, output);
    committed = true;
    const info = await stat(output);
    return {
      path: path.relative(await realpath(workspaceRoot), output).split(path.sep).join("/"),
      bytes: info.size,
      sha256,
      contentType: response.headers.get("content-type"),
      contentDisposition: response.headers.get("content-disposition"),
    };
  } finally {
    if (!committed) await rm(temp, { force: true }).catch(() => {});
  }
}
