const PLUGIN_ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;

function compareVersions(left, right) {
  const a = String(left).replace(/^v/, "").split(".").map(Number);
  const b = String(right).replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const delta = (a[i] ?? 0) - (b[i] ?? 0);
    if (delta) return Math.sign(delta);
  }
  return 0;
}

export function validatePluginManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new TypeError("Plugin manifest must be an object");
  }
  if (typeof manifest.id !== "string" || !PLUGIN_ID.test(manifest.id)) {
    throw new TypeError("Plugin id must be a stable lowercase identifier");
  }
  if (typeof manifest.name !== "string" || !manifest.name.trim()) {
    throw new TypeError("Plugin name is required");
  }
  if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+$/.test(manifest.version)) {
    throw new TypeError("Plugin version must use major.minor.patch");
  }
  if (typeof manifest.apiVersion !== "string" || !manifest.apiVersion.trim()) {
    throw new TypeError("Plugin apiVersion is required");
  }
  if (!["builtin", "managed"].includes(manifest.installation)) {
    throw new TypeError("Plugin installation must be builtin or managed");
  }
  if (!Array.isArray(manifest.capabilities) || manifest.capabilities.some(x => typeof x !== "string" || !x.trim())) {
    throw new TypeError("Plugin capabilities must be an array of non-empty strings");
  }
  return Object.freeze({
    id: manifest.id,
    name: manifest.name.trim(),
    version: manifest.version,
    apiVersion: manifest.apiVersion,
    installation: manifest.installation,
    capabilities: Object.freeze([...new Set(manifest.capabilities)]),
    runtime: manifest.runtime && typeof manifest.runtime === "object"
      ? Object.freeze({ min: manifest.runtime.min ?? null, max: manifest.runtime.max ?? null })
      : Object.freeze({ min: null, max: null })
  });
}

export function assessPluginCompatibility(manifest, hostApiVersion, runtimeVersion) {
  const plugin = validatePluginManifest(manifest);
  if (plugin.apiVersion !== hostApiVersion) {
    return { compatible: false, reason: "api-version-mismatch" };
  }
  if (plugin.runtime.min && compareVersions(runtimeVersion, plugin.runtime.min) < 0) {
    return { compatible: false, reason: "runtime-too-old" };
  }
  if (plugin.runtime.max && compareVersions(runtimeVersion, plugin.runtime.max) > 0) {
    return { compatible: false, reason: "runtime-too-new" };
  }
  return { compatible: true, reason: null };
}

/**
 * Registry for trusted, application-known plugins.
 * This layer manages metadata and enablement only; it never evaluates plugin code.
 */
export class PluginManager {
  #plugins = new Map();
  #enabled = new Set();
  #hostApiVersion;
  #runtimeVersion;
  #persist;

  constructor({ manifests = [], hostApiVersion, runtimeVersion, persist = async () => {} } = {}) {
    if (!hostApiVersion) throw new TypeError("hostApiVersion is required");
    this.#hostApiVersion = hostApiVersion;
    this.#runtimeVersion = runtimeVersion ?? "0.0.0";
    this.#persist = persist;
    for (const manifest of manifests) this.register(manifest);
  }

  register(manifest) {
    const plugin = validatePluginManifest(manifest);
    if (this.#plugins.has(plugin.id)) throw new Error(`Plugin already registered: ${plugin.id}`);
    this.#plugins.set(plugin.id, plugin);
    return this.get(plugin.id);
  }

  list() {
    return [...this.#plugins.values()].map(plugin => this.#snapshot(plugin));
  }

  get(id) {
    const plugin = this.#plugins.get(id);
    return plugin ? this.#snapshot(plugin) : null;
  }

  async enable(id) {
    const plugin = this.#plugins.get(id);
    if (!plugin) throw new Error(`Unknown plugin: ${id}`);
    const compatibility = assessPluginCompatibility(plugin, this.#hostApiVersion, this.#runtimeVersion);
    if (!compatibility.compatible) {
      const error = new Error(`Plugin is incompatible: ${compatibility.reason}`);
      error.code = compatibility.reason;
      throw error;
    }
    this.#enabled.add(id);
    await this.#persist({ id, enabled: true });
    return this.get(id);
  }

  async disable(id) {
    if (!this.#plugins.has(id)) throw new Error(`Unknown plugin: ${id}`);
    this.#enabled.delete(id);
    await this.#persist({ id, enabled: false });
    return this.get(id);
  }

  #snapshot(plugin) {
    const compatibility = assessPluginCompatibility(plugin, this.#hostApiVersion, this.#runtimeVersion);
    return { ...plugin, capabilities: [...plugin.capabilities], enabled: this.#enabled.has(plugin.id), ...compatibility };
  }
}
