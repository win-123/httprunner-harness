import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const TERMINAL = new Set(["succeeded", "failed", "cancelled", "interrupted"]);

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
  })).filter(run => typeof run.id === "string" && typeof run.startedAt === "string")
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 100);
}

export async function saveRunHistory(filePath, runs) {
  const payload = JSON.stringify({ version: 1, runs: serializeRunHistory(runs) }, null, 2);
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = filePath + "." + crypto.randomUUID() + ".tmp";
  try {
    await writeFile(temporary, payload, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, filePath);
  } catch (error) {
    const { unlink } = await import("node:fs/promises");
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

export async function loadRunHistory(filePath) {
  let parsed;
  try { parsed = JSON.parse(await readFile(filePath, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
  if (parsed?.version !== 1 || !Array.isArray(parsed.runs)) return [];
  return serializeRunHistory(parsed.runs).map(run => ({
    ...run,
    status: run.finishedAt ? run.status : "interrupted",
    finishedAt: run.finishedAt || new Date().toISOString(),
    events: [],
    clients: new Set(),
    controller: new AbortController(),
  }));
}
