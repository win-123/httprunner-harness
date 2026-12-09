import crypto from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const MAX_SESSIONS = 2000;
const MAX_EVENTS_PER_SESSION = 500;
const DEVICE_KEY = device => `${device.platform}:${device.serial}`;

function normalizeDevice(device) {
  if (!device || !["android", "ios"].includes(device.platform)
    || typeof device.serial !== "string" || !device.serial.trim() || device.serial.length > 512) {
    throw new TypeError("A valid Android or iOS device is required.");
  }
  return { platform: device.platform, serial: device.serial };
}

function validTimestamp(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function normalizeSessionHistory(raw, maxSessions) {
  const parsed = JSON.parse(raw);
  if (parsed?.version !== 1 || !Array.isArray(parsed.sessions)) {
    throw new Error("Unsupported UIXT device session history format.");
  }
  const seen = new Set();
  const recovered = [];
  for (const item of parsed.sessions) {
    if (!item || typeof item.id !== "string" || !item.id.trim() || item.id.length > 128 || seen.has(item.id)
      || !item.device || !["android", "ios"].includes(item.device.platform)
      || typeof item.device.serial !== "string" || !item.device.serial.trim() || item.device.serial.length > 512
      || !["active", "closed"].includes(item.status) || !validTimestamp(item.openedAt)
      || !(item.mcpProcessGeneration == null || (Number.isSafeInteger(item.mcpProcessGeneration) && item.mcpProcessGeneration >= 0))
      || !Array.isArray(item.events)) continue;
    if (item.status === "closed" && (!validTimestamp(item.closedAt) || typeof item.closeReason !== "string" || !item.closeReason.trim())) continue;
    if (item.status === "active" && (item.closedAt != null || item.closeReason != null)) continue;
    const events = item.events.filter(event => event && typeof event.id === "string" && event.id.trim()
      && typeof event.type === "string" && event.type.trim() && validTimestamp(event.at)
      && event.details && typeof event.details === "object" && !Array.isArray(event.details))
      .slice(-MAX_EVENTS_PER_SESSION)
      .map(event => ({ id: event.id.slice(0, 128), type: event.type.slice(0, 100), at: event.at, details: structuredClone(event.details) }));
    if (!events.length) continue;
    seen.add(item.id);
    recovered.push({
      id: item.id, device: { platform: item.device.platform, serial: item.device.serial },
      status: item.status, mcpProcessGeneration: item.mcpProcessGeneration ?? null,
      openedAt: item.openedAt, closedAt: item.closedAt ?? null, closeReason: item.closeReason ?? null, events,
    });
  }
  return recovered.slice(-maxSessions);
}

export function createUixtDeviceSessionStore({ filePath, maxSessions = MAX_SESSIONS } = {}) {
  if (typeof filePath !== "string" || !filePath.trim()) throw new TypeError("filePath is required.");
  if (!Number.isInteger(maxSessions) || maxSessions < 1 || maxSessions > 20_000) throw new RangeError("maxSessions must be between 1 and 20000.");
  const directory = path.dirname(filePath);
  const backupPath = filePath + ".bak";
  let sessions = [];
  let initialized = false;
  let writeQueue = Promise.resolve();

  async function writeSnapshot(target, snapshot) {
    const temporary = target + "." + crypto.randomUUID() + ".tmp";
    try {
      await writeFile(temporary, snapshot, { mode: 0o600, flag: "wx" });
      await chmod(temporary, 0o600);
      await rename(temporary, target);
    } catch (error) {
      const { unlink } = await import("node:fs/promises");
      await unlink(temporary).catch(() => {});
      throw error;
    }
  }

  async function persist() {
    const serialized = JSON.stringify({ version: 1, sessions });
    await writeSnapshot(backupPath, serialized);
    await writeSnapshot(filePath, serialized);
  }

  function serialize(task) {
    const next = writeQueue.catch(() => {}).then(task);
    writeQueue = next.catch(() => {});
    return next;
  }

  function mutateAndPersist(mutator) {
    return serialize(async () => {
      const previous = sessions;
      sessions = structuredClone(sessions);
      try {
        const result = await mutator();
        await persist();
        return result;
      } catch (error) {
        sessions = previous;
        throw error;
      }
    });
  }

  function appendEvent(session, type, details = {}, at = new Date().toISOString()) {
    session.events.push({
      id: crypto.randomUUID(), type, at,
      details: details && typeof details === "object" ? structuredClone(details) : {},
    });
    if (session.events.length > MAX_EVENTS_PER_SESSION) session.events.splice(0, session.events.length - MAX_EVENTS_PER_SESSION);
  }

  function snapshot(session) {
    return structuredClone(session);
  }

  return {
    async initialize() {
      if (initialized) return;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await chmod(directory, 0o700);
      let recovered;
      try {
        recovered = normalizeSessionHistory(await readFile(filePath, "utf8"), maxSessions);
      } catch (primaryError) {
        try {
          recovered = normalizeSessionHistory(await readFile(backupPath, "utf8"), maxSessions);
        } catch (backupError) {
          if (primaryError.code === "ENOENT" && backupError.code === "ENOENT") recovered = [];
          else throw new Error("Could not load UIXT device session history or recover its backup: " + backupError.message, { cause: primaryError });
        }
      }
      const previous = sessions;
      sessions = recovered;
      const now = new Date().toISOString();
      for (const session of sessions) {
        if (session.status === "active") {
          session.status = "closed";
          session.closedAt = now;
          session.closeReason = "application-restarted";
          appendEvent(session, "application-restarted", { reason: "application-restarted" }, now);
        }
      }
      try {
        await serialize(async () => { await persist(); });
        initialized = true;
      } catch (error) {
        sessions = previous;
        throw error;
      }
    },
    },
    async open({ device, mcpProcessGeneration = null, reason = "device-selected", at = new Date().toISOString() } = {}) {
      if (!initialized) throw new Error("UIXT device session store is not initialized.");
      const normalized = normalizeDevice(device);
      if (!(mcpProcessGeneration == null || (Number.isSafeInteger(mcpProcessGeneration) && mcpProcessGeneration >= 0))) {
        throw new TypeError("mcpProcessGeneration must be a non-negative safe integer or null.");
      }
      if (!validTimestamp(at)) throw new TypeError("A valid ISO timestamp is required.");
      if (typeof reason !== "string" || !reason.trim() || reason.length > 160) throw new TypeError("A valid session reason is required.");
      return mutateAndPersist(async () => {
        const key = DEVICE_KEY(normalized);
        for (const session of sessions) {
          if (session.status === "active" && DEVICE_KEY(session.device) === key) {
            if (session.mcpProcessGeneration === mcpProcessGeneration) return snapshot(session);
            session.status = "closed";
            session.closedAt = at;
            session.closeReason = "mcp-reconnected";
            appendEvent(session, "mcp-reconnected", { previousGeneration: session.mcpProcessGeneration, nextGeneration: mcpProcessGeneration }, at);
          }
        }
        const session = {
          id: crypto.randomUUID(), device: normalized, status: "active",
          mcpProcessGeneration, openedAt: at, closedAt: null, closeReason: null, events: [],
        };
        appendEvent(session, "session-opened", { reason, mcpProcessGeneration }, at);
        sessions.push(session);
        sessions = sessions.slice(-maxSessions);
        return snapshot(session);
      });
    },
    async close(id, { reason = "device-session-closed", details = {}, at = new Date().toISOString() } = {}) {
      if (!initialized) throw new Error("UIXT device session store is not initialized.");
      if (!validTimestamp(at)) throw new TypeError("A valid ISO timestamp is required.");
      if (typeof reason !== "string" || !reason.trim() || reason.length > 160) throw new TypeError("A valid session reason is required.");
      return mutateAndPersist(async () => {
        const session = sessions.find(item => item.id === id);
        if (!session || session.status !== "active") return null;
        session.status = "closed";
        session.closedAt = at;
        session.closeReason = reason;
        appendEvent(session, "session-closed", { reason, ...details }, at);
        return snapshot(session);
      });
    },
    async closeGeneration(mcpProcessGeneration, { reason = "mcp-reconnected", details = {}, at = new Date().toISOString() } = {}) {
      if (!initialized) throw new Error("UIXT device session store is not initialized.");
      if (!validTimestamp(at)) throw new TypeError("A valid ISO timestamp is required.");
      if (typeof reason !== "string" || !reason.trim() || reason.length > 160) throw new TypeError("A valid session reason is required.");
      return mutateAndPersist(async () => {
        const targets = sessions.filter(item => item.status === "active" && item.mcpProcessGeneration === mcpProcessGeneration);
        const closed = [];
        for (const session of targets) {
          session.status = "closed";
          session.closedAt = at;
          session.closeReason = reason;
          appendEvent(session, "session-closed", { reason, ...details }, at);
          closed.push(snapshot(session));
        }
        return closed;
      });
    },
    async closeActive({ device, reason = "device-session-closed", details = {} } = {}) {
      if (!initialized) throw new Error("UIXT device session store is not initialized.");
      if (typeof reason !== "string" || !reason.trim() || reason.length > 160) throw new TypeError("A valid session reason is required.");
      const normalized = device ? normalizeDevice(device) : null;
      return mutateAndPersist(async () => {
        const targets = sessions.filter(item => item.status === "active"
          && (!normalized || DEVICE_KEY(item.device) === DEVICE_KEY(normalized)));
        const closed = [];
        for (const session of targets) {
          session.status = "closed";
          session.closedAt = new Date().toISOString();
          session.closeReason = reason;
          appendEvent(session, "session-closed", { reason, ...details }, session.closedAt);
          closed.push(snapshot(session));
        }
        return closed;
      });
    },
    getActive(device, mcpProcessGeneration) {
      if (!initialized) throw new Error("UIXT device session store is not initialized.");
      const normalized = normalizeDevice(device);
      const found = [...sessions].reverse().find(item => item.status === "active"
        && DEVICE_KEY(item.device) === DEVICE_KEY(normalized)
        && (mcpProcessGeneration == null || item.mcpProcessGeneration === mcpProcessGeneration));
      return found ? snapshot(found) : null;
    },
    get(id) {
      const found = sessions.find(item => item.id === id);
      return found ? snapshot(found) : null;
    },
    list({ serial, platform, status, limit = 100, offset = 0 } = {}) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 500 || !Number.isInteger(offset) || offset < 0 || offset > 1_000_000) {
        throw new RangeError("Invalid UIXT session pagination.");
      }
      const filtered = sessions.filter(item => (!serial || item.device.serial.toLowerCase().includes(String(serial).toLowerCase()))
        && (!platform || item.device.platform === platform) && (!status || item.status === status));
      filtered.sort((a, b) => String(b.openedAt).localeCompare(String(a.openedAt)));
      return { total: filtered.length, limit, offset, sessions: filtered.slice(offset, offset + limit).map(snapshot) };
    },
    timeline(id) {
      const session = sessions.find(item => item.id === id);
      return session ? { session: snapshot(session), events: structuredClone(session.events).sort((a, b) => a.at.localeCompare(b.at)) } : null;
    },
  };
}
