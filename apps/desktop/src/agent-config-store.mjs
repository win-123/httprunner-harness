import { mkdir, readFile, rename, writeFile, unlink } from "node:fs/promises";
import path from "node:path";

const CONFIG_VERSION = 1;
function validateConfig(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || value.provider !== "deepseek-official"
    || typeof value.model !== "string" || !value.model.trim() || value.model.length > 200
    || typeof value.apiKey !== "string" || !value.apiKey.trim() || value.apiKey.length > 4096) {
    const error = new TypeError("Agent config requires the deepseek-official provider, a model ID, and an API key.");
    error.code = "AGENT_CONFIG_INVALID";
    throw error;
  }
  return { provider: value.provider, model: value.model.trim(), apiKey: value.apiKey };
}
export function createAgentConfigStore({ safeStorage, filePath } = {}) {
  if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== "function"
    || typeof safeStorage.encryptString !== "function" || typeof safeStorage.decryptString !== "function"
    || typeof filePath !== "string" || !path.isAbsolute(filePath)) throw new TypeError("Electron safeStorage and an absolute config path are required.");
  async function read() {
    let envelope;
    try { envelope = JSON.parse(await readFile(filePath, "utf8")); }
    catch (error) { if (error.code === "ENOENT") return null; throw new Error("Saved Agent configuration could not be read."); }
    if (envelope?.version !== CONFIG_VERSION || typeof envelope.ciphertext !== "string") throw new Error("Saved Agent configuration has an unsupported format.");
    try { return validateConfig(JSON.parse(safeStorage.decryptString(Buffer.from(envelope.ciphertext, "base64")))); }
    catch { throw new Error("Saved Agent configuration could not be decrypted. Reconfigure the Agent API key."); }
  }
  return Object.freeze({
    async getPublicConfig() {
      const config = await read();
      return config ? { configured: true, provider: config.provider, model: config.model, hasApiKey: true }
        : { configured: false, provider: "deepseek-official", model: "", hasApiKey: false };
    },
    async getRuntimeConfig() {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("OS secure storage is unavailable.");
      return read();
    },
    async save(input) {
      if (!safeStorage.isEncryptionAvailable()) {
        const error = new Error("OS secure storage is unavailable; the API key was not saved.");
        error.code = "AGENT_SECURE_STORAGE_UNAVAILABLE";
        throw error;
      }
      const config = validateConfig(input);
      await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
      const ciphertext = safeStorage.encryptString(JSON.stringify(config)).toString("base64");
      const temporaryPath = filePath + ".tmp";
      await writeFile(temporaryPath, JSON.stringify({ version: CONFIG_VERSION, ciphertext }) + "\n", { mode: 0o600 });
      await rename(temporaryPath, filePath);
      return { configured: true, provider: config.provider, model: config.model, hasApiKey: true };
    },
    async clear() {
      try { await unlink(filePath); } catch (error) { if (error.code !== "ENOENT") throw error; }
      return { configured: false, provider: "deepseek-official", model: "", hasApiKey: false };
    },
  });
}
