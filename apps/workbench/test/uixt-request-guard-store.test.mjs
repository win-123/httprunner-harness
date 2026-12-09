import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createPersistentUixtRequestGuard } from "../src/uixt-request-guard-store.mjs";

test("persists claims and rejects duplicates after creating a new guard", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "uixt-request-guard-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "requests.json");
  const first = createPersistentUixtRequestGuard({ filePath });
  await first.initialize();
  assert.equal(await first.claim("request-0001"), true);
  const second = createPersistentUixtRequestGuard({ filePath });
  await second.initialize();
  assert.equal(await second.claim("request-0001"), false);
  assert.equal(second.size, 1);
});

test("serializes concurrent claims and bounds retained entries", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "uixt-request-guard-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const guard = createPersistentUixtRequestGuard({ filePath: path.join(dir, "requests.json"), maxEntries: 2 });
  await guard.initialize();
  const results = await Promise.all([guard.claim("request-0001"), guard.claim("request-0001")]);
  assert.deepEqual(results, [true, false]);
  await guard.claim("request-0002");
  await guard.claim("request-0003");
  assert.equal(guard.size, 2);
  const stored = JSON.parse(await readFile(path.join(dir, "requests.json"), "utf8"));
  assert.equal(stored.entries.length, 2);
});

test("expires old entries during initialization", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "uixt-request-guard-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "requests.json");
  const now = 10_000_000;
  const { writeFile } = await import("node:fs/promises");
  await writeFile(filePath, JSON.stringify({ version: 1, entries: [
    { id: "request-expired", timestamp: now - 1000 },
    { id: "request-current", timestamp: now - 10 },
  ] }));
  const guard = createPersistentUixtRequestGuard({ filePath, now: () => now, retentionMs: 100 });
  await guard.initialize();
  assert.equal(guard.has("request-expired"), false);
  assert.equal(guard.has("request-current"), true);
});

test("fails closed when durable claim cannot be written", async () => {
  const guard = createPersistentUixtRequestGuard({
    filePath: "/virtual/requests.json",
    mkdirImpl: async () => {},
    writeFileImpl: async () => { throw new Error("disk unavailable"); },
  });
  await guard.initialize();
  await assert.rejects(guard.claim("request-0001"), /disk unavailable/);
  assert.equal(guard.has("request-0001"), false);
});
