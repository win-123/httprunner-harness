import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";


export function sanitizeRunOutput(value) {
  if (typeof value !== "string") return "";
  return value.slice(-12000).replace(/(password|passwd|token|secret|authorization|cookie|api[-_]?key)(["'\s:=]+)([^,\s"'&]+)/gi, "$1$2[REDACTED]");
}

export function serializeRunHistory(runs) {
  return runs.map(run => ({
    id: run.id,
    command: run.command || "run",
    status: run.finishedAt ? run.status : "interrupted",
    args: Array.isArray(run.args) ? run.args.filter(value => typeof value === "string") : [],
    startedAt: run.startedAt,
    finishedAt: run.finishedAt || null,
    exitCode: Number.isInteger(run.exitCode) ? run.exitCode : null,
    signal: typeof run.signal === "string" ? run.signal : null,
    reports: Array.isArray(run.reports) ? run.reports : [],
    reportDiscovery: run.reportDiscovery || "not_applicable",
    kind: run.kind === "uixt" ? "uixt" : "httprunner",
    toolName: typeof run.toolName === "string" ? run.toolName : null,
    device: run.device && typeof run.device === "object" ? { platform: run.device.platform, serial: run.device.serial } : null,
    uixt: run.uixt && typeof run.uixt === "object" ? run.uixt : null,
    durationMs: Number.isFinite(run.durationMs) ? run.durationMs : null,
    error: typeof run.error === "string" ? sanitizeRunOutput(run.error).slice(0, 4000) : null,
    output: sanitizeRunOutput(run.output),
  })).filter(run => typeof run.id === "string" && typeof run.startedAt === "string")
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 100);
}

export async function saveRunHistory(filePath, runs) {
  const payload = JSON.stringify({ version: 1, runs: serializeRunHistory(runs) }, null, 2);
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = filePath + "." + crypto.randomUUID() + ".tmp";
  try {
    await writeFile(temporary, payload, { encoding: "utf8", mode: 0o600 });
    try { await copyFile(filePath, filePath + ".bak"); } catch (error) { if (error.code !== "ENOENT") throw error; }
    await rename(temporary, filePath);
  } catch (error) {
    const { unlink } = await import("node:fs/promises");
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

async function readValidHistory(filePath) {
  const parsed = JSON.parse(await readFile(filePath, "utf8"));
  if (parsed?.version !== 1 || !Array.isArray(parsed.runs)) throw new Error("Unsupported run history format");
  return serializeRunHistory(parsed.runs);
}

export async function loadRunHistory(filePath) {
  try {
    return (await readValidHistory(filePath)).map(run => ({
      ...run, status: run.finishedAt ? run.status : "interrupted",
      finishedAt: run.finishedAt || new Date().toISOString(),
      events: [], clients: new Set(), controller: new AbortController(),
    }));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    const backupPath = filePath + ".bak";
    try {
      const recovered = await readValidHistory(backupPath);
      await rename(filePath, filePath + ".corrupt-" + Date.now()).catch(() => {});
      return recovered.map(run => ({
        ...run, status: run.finishedAt ? run.status : "interrupted",
        finishedAt: run.finishedAt || new Date().toISOString(),
        events: [], clients: new Set(), controller: new AbortController(),
      }));
    } catch {
      if (error.code !== "ENOENT") await rename(filePath, filePath + ".corrupt-" + Date.now()).catch(() => {});
      return [];
    }
  }
}
