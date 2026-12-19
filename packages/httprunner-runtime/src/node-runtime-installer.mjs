import crypto from "node:crypto";
import path from "node:path";
import { createWriteStream } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { getNodeRuntimeArtifact, verifySignedNodeRuntimeManifest } from "./node-runtime.mjs";
import { extractNodeRuntimeExecutable } from "./node-runtime-archive.mjs";
import { verifyManagedNodeExecutable } from "./node-runtime-verify.mjs";

const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;

function trustedArtifactUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.hostname !== "nodejs.org" ||
      url.username || url.password || url.port || url.search || url.hash) {
    throw new Error("Untrusted managed Node runtime download URL.");
  }
  return url;
}

/**
 * Downloads only a signed, allow-listed Node.js archive. The archive is not
 * extracted here: extraction and executable health checks are a separate,
 * security-sensitive installation phase.
 */
export async function downloadVerifiedNodeRuntimeArchive({
  appDataDir,
  manifestEnvelope,
  publicKeyPem,
  platform = process.platform,
  arch = process.arch,
  fetchImpl = globalThis.fetch,
  onProgress,
}) {
  if (typeof appDataDir !== "string" || !path.isAbsolute(appDataDir)) {
    throw new Error("Managed Node runtime requires an absolute application data directory.");
  }
  if (typeof fetchImpl !== "function") throw new Error("Managed Node runtime fetch implementation is unavailable.");

  const manifest = verifySignedNodeRuntimeManifest(manifestEnvelope, publicKeyPem);
  const artifact = getNodeRuntimeArtifact(platform, arch, manifest);
  const url = trustedArtifactUrl(artifact.url);
  const response = await fetchImpl(url.href, { redirect: "error" });
  if (!response?.ok || response.status !== 200) {
    await response?.body?.cancel?.().catch(() => {});
    throw new Error(`Managed Node runtime download failed (HTTP ${response?.status ?? "unknown"}).`);
  }
  if (response.url && response.url !== url.href) {
    await response.body?.cancel?.().catch(() => {});
    throw new Error("Managed Node runtime download redirected away from its signed URL.");
  }

  const contentLength = response.headers?.get?.("content-length");
  if (contentLength !== null && contentLength !== undefined &&
      (!/^\d+$/.test(contentLength) || Number(contentLength) !== artifact.size)) {
    await response.body?.cancel?.().catch(() => {});
    throw new Error("Managed Node runtime download size does not match the signed manifest.");
  }
  if (!response.body) throw new Error("Managed Node runtime download has no response body.");

  const downloadDir = path.join(appDataDir, "runtime", "node-downloads");
  await mkdir(downloadDir, { recursive: true, mode: 0o700 });
  const destination = path.join(downloadDir, artifact.fileName);
  const temporary = path.join(downloadDir, `.partial-${artifact.fileName}-${process.pid}-${crypto.randomBytes(8).toString("hex")}`);
  const digest = crypto.createHash("sha256");
  let received = 0;
  const verifier = new Transform({
    transform(chunk, encoding, callback) {
      received += chunk.length;
      if (received > artifact.size || received > MAX_DOWNLOAD_BYTES) {
        callback(new Error("Managed Node runtime download exceeds its signed size limit."));
        return;
      }
      digest.update(chunk);
      onProgress?.({ received, total: artifact.size });
      callback(null, chunk);
    },
  });

  try {
    await pipeline(
      Readable.fromWeb(response.body),
      verifier,
      createWriteStream(temporary, { flags: "wx", mode: 0o600 }),
    );
    if (received !== artifact.size) {
      throw new Error("Managed Node runtime download is incomplete or has an unexpected size.");
    }
    if (digest.digest("hex") !== artifact.sha256) {
      throw new Error("Managed Node runtime archive SHA-256 verification failed.");
    }
    await rm(destination, { force: true });
    await rename(temporary, destination);
    const info = await stat(destination);
    if (!info.isFile() || info.size !== artifact.size) {
      await rm(destination, { force: true });
      throw new Error("Managed Node runtime archive failed its post-install verification.");
    }
    return { ...artifact, archivePath: destination, size: info.size };
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}
