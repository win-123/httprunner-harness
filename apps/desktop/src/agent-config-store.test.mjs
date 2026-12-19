import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createAgentConfigStore } from "./agent-config-store.mjs";

const storage = () => ({
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from("encrypted:" + value),
  decryptString: value => {
    const text = value.toString();
    if (!text.startsWith("encrypted:")) throw new Error("bad ciphertext");
    return text.slice("encrypted:".length);
  },
});
test("encrypts secrets and returns only a redacted config descriptor", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "harness-agent-config-"));
  try {
    const store = createAgentConfigStore({ safeStorage: storage(), filePath: path.join(dir, "agent.enc") });
    const saved = await store.save({ provider: "deepseek-official", model: "deepseek-v4-flash", apiKey: "sk-test-secret" });
    const raw = await readFile(path.join(dir, "agent.enc"), "utf8");
    assert.doesNotMatch(raw, /sk-test-secret/);
    assert.deepEqual(saved, { configured: true, provider: "deepseek-official", model: "deepseek-v4-flash", hasApiKey: true });
    assert.deepEqual(await store.getPublicConfig(), saved);
    assert.deepEqual(await store.getRuntimeConfig(), { provider: "deepseek-official", model: "deepseek-v4-flash", apiKey: "sk-test-secret" });
    await store.clear();
    assert.equal((await store.getPublicConfig()).configured, false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("refuses plaintext fallback when OS encryption is unavailable", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "harness-agent-config-"));
  try {
    const store = createAgentConfigStore({ safeStorage: { ...storage(), isEncryptionAvailable: () => false }, filePath: path.join(dir, "agent.enc") });
    await assert.rejects(store.save({ provider: "deepseek-official", model: "m", apiKey: "secret" }), { code: "AGENT_SECURE_STORAGE_UNAVAILABLE" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("rejects unknown providers and missing credentials", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "harness-agent-config-"));
  try {
    const store = createAgentConfigStore({ safeStorage: storage(), filePath: path.join(dir, "agent.enc") });
    await assert.rejects(store.save({ provider: "openai", model: "m", apiKey: "secret" }), { code: "AGENT_CONFIG_INVALID" });
    await assert.rejects(store.save({ provider: "deepseek-official", model: "m", apiKey: " " }), { code: "AGENT_CONFIG_INVALID" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
