import { access, lstat, readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";

const RUN_ID = /^\d{14}$/;
const ROOT_FILES = new Set(["report.html", "hrp_summary.json", "hrp.log", "case.json"]);
const ARTIFACT_DIRS = new Set(["screenshots", "downloads", "action_log"]);
const MAX_SUMMARY_BYTES = 5 * 1024 * 1024;
const MAX_ARTIFACT_BYTES = 25 * 1024 * 1024;
const MAX_ARTIFACTS_PER_RUN = 1000;
const MAX_DEPTH = 4;

function inside(root, candidate) {
  return candidate === root || candidate.startsWith(root + path.sep);
}

function safeRelativeArtifact(input) {
  if (typeof input !== "string" || !input || input.includes("\0") || input.includes("\\")) {
    throw new Error("Invalid report artifact path.");
  }
  const normalized = path.posix.normalize(input);
  if (normalized.startsWith("/") || normalized === ".." || normalized.startsWith("../") || normalized !== input) {
    throw new Error("Invalid report artifact path.");
  }
  const parts = normalized.split("/");
  if (parts.length === 1 && ROOT_FILES.has(parts[0])) return normalized;
  if (parts.length > 1 && ARTIFACT_DIRS.has(parts[0]) && parts.slice(1).every(part => part && part !== "." && part !== ".." && !part.startsWith("."))) return normalized;
  throw new Error("Report artifact is not available.");
}

function contentTypeFor(file) {
  const ext = path.extname(file).toLowerCase();
  return ({
    ".html": "text/html; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".log": "text/plain; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".zip": "application/zip",
    ".pdf": "application/pdf"
  })[ext] || "application/octet-stream";
}

async function collectArtifacts(runDir, relative = "", depth = 0, output = []) {
  if (depth > MAX_DEPTH || output.length >= MAX_ARTIFACTS_PER_RUN) return output;
  let entries = [];
  try { entries = await readdir(path.join(runDir, relative), { withFileTypes: true }); } catch { return output; }
  for (const entry of entries) {
    if (output.length >= MAX_ARTIFACTS_PER_RUN) break;
    if (entry.name.startsWith(".")) continue;
    const rel = relative ? relative + "/" + entry.name : entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (depth === 0 && ARTIFACT_DIRS.has(entry.name)) await collectArtifacts(runDir, rel, depth + 1, output);
      else if (depth > 0) await collectArtifacts(runDir, rel, depth + 1, output);
      continue;
    }
    if (!entry.isFile()) continue;
    if (depth === 0 && !ROOT_FILES.has(entry.name)) continue;
    try {
      const info = await stat(path.join(runDir, rel));
      output.push({ path: rel, name: entry.name, size: info.size, modifiedAt: info.mtime.toISOString(), contentType: contentTypeFor(entry.name) });
    } catch {}
  }
  return output;
}

async function resolveResultsRoot(workspace) {
  const workspaceRoot = await realpath(path.resolve(workspace));
  const resultsRoot = await realpath(path.join(workspaceRoot, "results"));
  if (!inside(workspaceRoot, resultsRoot)) throw new Error("Report results directory is outside the workspace.");
  return { workspaceRoot, resultsRoot };
}

export async function listReportRuns(workspace, { limit = 50 } = {}) {
  let resultsRoot;
  try { ({ resultsRoot } = await resolveResultsRoot(workspace)); } catch { return []; }
  let entries = [];
  try { entries = await readdir(resultsRoot, { withFileTypes: true }); } catch { return []; }
  const candidates = entries.filter(entry => entry.isDirectory() && RUN_ID.test(entry.name)).sort((a, b) => b.name.localeCompare(a.name)).slice(0, Math.max(1, Math.min(Number(limit) || 50, 100)));
  const runs = [];
  for (const entry of candidates) {
    const runDir = path.join(resultsRoot, entry.name);
    let runReal;
    try { runReal = await realpath(runDir); } catch { continue; }
    if (!inside(resultsRoot, runReal)) continue;
    let summary = null;
    try {
      const summaryPath = path.join(runReal, "hrp_summary.json");
      const info = await lstat(summaryPath);
      const summaryReal = await realpath(summaryPath);
      if (!info.isSymbolicLink() && info.isFile() && info.size <= MAX_SUMMARY_BYTES && inside(runReal, summaryReal)) {
        summary = JSON.parse(await readFile(summaryPath, "utf8"));
        if (!summary || typeof summary !== "object" || Array.isArray(summary)) summary = null;
      }
    } catch {}
    const artifacts = await collectArtifacts(runReal);
    runs.push({
      id: entry.name,
      startedAt: entry.name,
      success: typeof summary?.success === "boolean" ? summary.success : null,
      stats: summary?.stat && typeof summary.stat === "object" ? summary.stat : null,
      caseCount: Array.isArray(summary?.details) ? summary.details.length : null,
      artifacts
    });
  }
  return runs;
}

export async function resolveReportArtifact(workspace, runId, artifactPath) {
  if (typeof runId !== "string" || !RUN_ID.test(runId)) throw new Error("Invalid report run id.");
  const relative = safeRelativeArtifact(artifactPath);
  const { resultsRoot } = await resolveResultsRoot(workspace);
  const runDir = await realpath(path.join(resultsRoot, runId));
  if (!inside(resultsRoot, runDir)) throw new Error("Report run is outside the workspace.");
  const target = await realpath(path.resolve(runDir, ...relative.split("/")));
  if (!inside(runDir, target)) throw new Error("Report artifact is outside the run directory.");
  const info = await stat(target);
  if (!info.isFile()) throw new Error("Report artifact is not a file.");
  if (info.size > MAX_ARTIFACT_BYTES) throw new Error("Report artifact exceeds the 25 MiB viewing limit.");
  await access(target);
  return { path: target, size: info.size, contentType: contentTypeFor(target), name: path.basename(target) };
}
