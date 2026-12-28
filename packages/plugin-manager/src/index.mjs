const PLUGIN_ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parseVersion(value, label = "Version") {
  if (typeof value !== "string" || !SEMVER.test(value)) throw new TypeError(`${label} must use major.minor.patch`);
  return value.split(".").map(Number);
}

function compareVersions(left, right) {
  const a = parseVersion(left, "Runtime version");
  const b = parseVersion(right, "Runtime constraint");
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return Math.sign(a[i] - b[i]);
  return 0;
}

export function validatePluginManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new TypeError("Plugin manifest must be an object");
  if (typeof manifest.id !== "string" || !PLUGIN_ID.test(manifest.id)) throw new TypeError("Plugin id must be a stable lowercase identifier");
  if (typeof manifest.name !== "string" || !manifest.name.trim()) throw new TypeError("Plugin name is required");
  parseVersion(manifest.version, "Plugin version");
  if (typeof manifest.apiVersion !== "string" || !manifest.apiVersion.trim()) throw new TypeError("Plugin apiVersion is required");
  if (!["builtin", "managed"].includes(manifest.installation)) throw new TypeError("Plugin installation must be builtin or managed");
  if (!Array.isArray(manifest.capabilities) || manifest.capabilities.some(x => typeof x !== "string" || !x.trim())) {
    throw new TypeError("Plugin capabilities must be an array of non-empty strings");
  }
  const runtime = manifest.runtime ?? {};
  if (!runtime || typeof runtime !== "object" || Array.isArray(runtime)) throw new TypeError("Plugin runtime constraints must be an object");
  const min = runtime.min ?? null, max = runtime.max ?? null;
  if (manifest.required !== undefined && typeof manifest.required !== "boolean") throw new TypeError("Plugin required flag must be a boolean");
  if (min !== null) parseVersion(min, "Minimum runtime version");
  if (max !== null) parseVersion(max, "Maximum runtime version");
  if (min && max && compareVersions(min, max) > 0) throw new TypeError("Minimum runtime version cannot exceed maximum runtime version");
  return Object.freeze({
    id: manifest.id, name: manifest.name.trim(), version: manifest.version, apiVersion: manifest.apiVersion,
    installation: manifest.installation,
    required: manifest.required === true,
    capabilities: Object.freeze([...new Set(manifest.capabilities.map(x => x.trim()))]),
    runtime: Object.freeze({ min, max })
  });
}

export function assessPluginCompatibility(manifest, hostApiVersion, runtimeVersion) {
  const plugin = validatePluginManifest(manifest);
  parseVersion(runtimeVersion, "Runtime version");
  if (plugin.apiVersion !== hostApiVersion) return { compatible: false, reason: "api-version-mismatch" };
  if (plugin.runtime.min && compareVersions(runtimeVersion, plugin.runtime.min) < 0) return { compatible: false, reason: "runtime-too-old" };
  if (plugin.runtime.max && compareVersions(runtimeVersion, plugin.runtime.max) > 0) return { compatible: false, reason: "runtime-too-new" };
  return { compatible: true, reason: null };
}

/** Registry for trusted, application-known plugin metadata; it never evaluates plugin code. */
export class PluginManager {
  #plugins = new Map();
  #enabled = new Set();
  #hostApiVersion;
  #runtimeVersion;
  #persist;
  #transitionQueues = new Map();

  constructor({ manifests = [], enabledPluginIds = [], hostApiVersion, runtimeVersion, persist = async () => {} } = {}) {
    if (typeof hostApiVersion !== "string" || !hostApiVersion.trim()) throw new TypeError("hostApiVersion is required");
    this.#hostApiVersion = hostApiVersion;
    this.#runtimeVersion = runtimeVersion ?? "0.0.0";
    parseVersion(this.#runtimeVersion, "Runtime version");
    if (typeof persist !== "function") throw new TypeError("persist must be a function");
    this.#persist = persist;
    for (const manifest of manifests) this.register(manifest);
    if (!Array.isArray(enabledPluginIds)) throw new TypeError("enabledPluginIds must be an array");
    for (const plugin of this.#plugins.values()) {
      if (plugin.required || enabledPluginIds.includes(plugin.id)) {
        const compatibility = assessPluginCompatibility(plugin, this.#hostApiVersion, this.#runtimeVersion);
        if (compatibility.compatible) this.#enabled.add(plugin.id);
      }
    }
  }

  register(manifest) {
    const plugin = validatePluginManifest(manifest);
    if (this.#plugins.has(plugin.id)) throw new Error(`Plugin already registered: ${plugin.id}`);
    this.#plugins.set(plugin.id, plugin);
    return this.get(plugin.id);
  }

  list() { return [...this.#plugins.values()].map(plugin => this.#snapshot(plugin)); }
  get(id) { const plugin = this.#plugins.get(id); return plugin ? this.#snapshot(plugin) : null; }

  #serializeTransition(id, operation) {
    const previous = this.#transitionQueues.get(id) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    this.#transitionQueues.set(id, current);
    return current.finally(() => {
      if (this.#transitionQueues.get(id) === current) this.#transitionQueues.delete(id);
    });
  }

  enable(id) {
    return this.#serializeTransition(id, async () => {
      const plugin = this.#plugins.get(id);
      if (!plugin) throw new Error(`Unknown plugin: ${id}`);
      const compatibility = assessPluginCompatibility(plugin, this.#hostApiVersion, this.#runtimeVersion);
      if (!compatibility.compatible) {
        const error = new Error(`Plugin is incompatible: ${compatibility.reason}`);
        error.code = compatibility.reason;
        throw error;
      }
      if (!this.#enabled.has(id)) {
        await this.#persist({ id, enabled: true });
        this.#enabled.add(id);
      }
      return this.get(id);
    });
  }

  disable(id) {
    return this.#serializeTransition(id, async () => {
      const plugin = this.#plugins.get(id);
      if (!plugin) throw new Error(`Unknown plugin: ${id}`);
      if (plugin.required) {
        const error = new Error("Required built-in plugins cannot be disabled.");
        error.code = "plugin-required";
        throw error;
      }
      if (this.#enabled.has(id)) {
        await this.#persist({ id, enabled: false });
        this.#enabled.delete(id);
      }
      return this.get(id);
    });
  }

  #snapshot(plugin) {
    const compatibility = assessPluginCompatibility(plugin, this.#hostApiVersion, this.#runtimeVersion);
    return { ...plugin, capabilities: [...plugin.capabilities], enabled: this.#enabled.has(plugin.id), ...compatibility };
  }
}
