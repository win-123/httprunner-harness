import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createPluginStateStore } from "../src/plugin-state-store.mjs";

test("initializes empty state and persists enablement across restarts", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "plugin-state-"));
  const filePath = path.join(directory, "state", "plugins.json");
  try {
    const first = createPluginStateStore({ filePath });
    assert.deepEqual(await first.initialize(), { schemaVersion: 1, enabled: [] });
    await first.setEnabled("keploy.converter", true);
    await first.setEnabled("httprunner.core", true);
    await first.setEnabled("keploy.converter", false);
    assert.deepEqual(first.snapshot(), { schemaVersion: 1, enabled: ["httprunner.core"] });
    const restarted = createPluginStateStore({ filePath });
    assert.deepEqual(await restarted.initialize(), { schemaVersion: 1, enabled: ["httprunner.core"] });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("serializes concurrent writes and leaves a valid state file", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "plugin-state-queue-"));
  const filePath = path.join(directory, "plugins.json");
  try {
    const store = createPluginStateStore({ filePath });
    await store.initialize();
    await Promise.all([
      store.setEnabled("httprunner.core", true),
      store.setEnabled("keploy.converter", true),
      store.setEnabled("httprunner.core", false)
    ]);
    assert.deepEqual(store.snapshot(), { schemaVersion: 1, enabled: ["keploy.converter"] });
    assert.deepEqual(JSON.parse(await readFile(filePath, "utf8")), store.snapshot());
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects corrupt and unsupported persisted state rather than silently resetting it", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "plugin-state-corrupt-"));
  const filePath = path.join(directory, "plugins.json");
  try {
    await writeFile(filePath, JSON.stringify({ schemaVersion: 2, enabled: ["httprunner.core"] }));
    const store = createPluginStateStore({ filePath });
    await assert.rejects(store.initialize(), /unsupported or invalid format/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("requires initialization before writes and validates identifiers", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "plugin-state-validation-"));
  try {
    const store = createPluginStateStore({ filePath: path.join(directory, "plugins.json") });
    await assert.rejects(store.setEnabled("httprunner.core", true), /initialized/);
    await store.initialize();
    await assert.rejects(store.setEnabled("../escape", true), /invalid/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
