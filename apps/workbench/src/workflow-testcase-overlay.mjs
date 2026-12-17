import { lstat, open, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { parseDocument, stringify } from "yaml";

const MAX_TESTCASE_BYTES = 1024 * 1024;
const MAX_CONTEXT_VARIABLES = 100;
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export function validateWorkflowOverlayOwnerRecord(value, { workspaceRoot, overlayPath } = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || value.schemaVersion !== 1
    || typeof value.runId !== "string" || !/^[0-9a-f-]{36}$/i.test(value.runId)
    || !Number.isSafeInteger(value.pid) || value.pid < 1
    || typeof value.createdAt !== "string" || !Number.isFinite(Date.parse(value.createdAt))
    || typeof value.workspace !== "string" || !path.isAbsolute(value.workspace)
    || typeof value.overlay !== "string" || !path.isAbsolute(value.overlay)
    || !value.file || typeof value.file !== "object" || Array.isArray(value.file)
    || !["device", "inode", "birthtimeNs"].every((key) => typeof value.file[key] === "string" && /^\d+$/.test(value.file[key]))
    || typeof value.file.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.file.sha256)) {
    throw new Error("Temporary testcase ownership record has an invalid schema.");
  }
  if (workspaceRoot !== undefined && value.workspace !== workspaceRoot) {
    throw new Error("Temporary testcase ownership record belongs to a different workspace.");
  }
  if (overlayPath !== undefined && value.overlay !== overlayPath) {
    throw new Error("Temporary testcase ownership record points to a different overlay.");
  }
  const relative = path.relative(value.workspace, value.overlay);
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error("Temporary testcase ownership record points outside its workspace.");
  }
  return value;
}

function cloneJsonValue(value) {
  const ancestors = new Set();
  function validate(item, location) {
    if (item === null || typeof item === "string" || typeof item === "boolean") return;
    if (typeof item === "number") {
      if (!Number.isFinite(item)) throw new Error("Workflow context contains a non-finite number at " + location + ".");
      return;
    }
    if (typeof item !== "object") throw new Error("Workflow context contains a non-JSON value at " + location + ".");
    if (ancestors.has(item)) throw new Error("Workflow context contains a circular value at " + location + ".");
    if (!Array.isArray(item) && ![Object.prototype, null].includes(Object.getPrototypeOf(item))) {
      throw new Error("Workflow context contains a non-plain object at " + location + ".");
    }
    ancestors.add(item);
    if (Array.isArray(item)) {
      for (let index = 0; index < item.length; index += 1) {
        if (!Object.hasOwn(item, index)) throw new Error("Workflow context contains a sparse array at " + location + ".");
        validate(item[index], location + "[" + index + "]");
      }
    } else {
      for (const key of Reflect.ownKeys(item)) {
        if (typeof key !== "string") throw new Error("Workflow context contains a symbol key at " + location + ".");
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
          throw new Error("Workflow context contains a non-JSON property at " + location + "." + key + ".");
        }
        validate(descriptor.value, location + "." + key);
      }
    }
    ancestors.delete(item);
  }
  validate(value, "root");
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error("Workflow context contains a non-JSON value.");
  return JSON.parse(encoded);
}

function assertPlainObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(label + " must be a plain object.");
  }
}

export async function createWorkflowTestcaseOverlay({ testcasePath, workspaceRoot, variables }) {
  if (!variables || typeof variables !== "object" || Array.isArray(variables)) {
    throw new TypeError("Workflow variables must be an object.");
  }
  const entries = Object.entries(variables);
  if (!entries.length) return null;
  if (entries.length > MAX_CONTEXT_VARIABLES) throw new Error("Workflow context exceeds the 100-variable limit.");

  const safeVariables = Object.create(null);
  for (const [name, value] of entries) {
    if (!VARIABLE_NAME.test(name) || ["__proto__", "prototype", "constructor"].includes(name)) {
      throw new Error("Workflow context contains an invalid variable name.");
    }
    safeVariables[name] = cloneJsonValue(value);
  }

  const rootReal = await realpath(workspaceRoot);
  const fileReal = await realpath(testcasePath);
  const relativeSource = path.relative(rootReal, fileReal);
  if (!relativeSource || relativeSource.startsWith(".." + path.sep) || relativeSource === ".." || path.isAbsolute(relativeSource)) {
    throw new Error("Resolved testcase is outside the workspace.");
  }

  const source = await readFile(fileReal, "utf8");
  if (Buffer.byteLength(source, "utf8") > MAX_TESTCASE_BYTES) throw new Error("Testcase exceeds the 1 MB overlay limit.");
  const extension = path.extname(fileReal).toLowerCase();
  let document;
  let serialized;
  if (extension === ".json") {
    document = JSON.parse(source);
    assertPlainObject(document, "Testcase root");
    assertPlainObject(document.config, "Testcase config");
    if (document.config.variables === undefined) document.config.variables = {};
    assertPlainObject(document.config.variables, "Testcase config.variables");
    document.config.variables = { ...document.config.variables, ...safeVariables };
    serialized = JSON.stringify(document, null, 2) + "\n";
  } else if (extension === ".yaml" || extension === ".yml") {
    const yaml = parseDocument(source, { uniqueKeys: true, maxAliasCount: 100 });
    if (yaml.errors.length) throw new Error("Testcase YAML cannot be safely parsed: " + yaml.errors[0].message);
    document = yaml.toJS({ maxAliasCount: 100 });
    assertPlainObject(document, "Testcase root");
    assertPlainObject(document.config, "Testcase config");
    if (document.config.variables === undefined) document.config.variables = {};
    assertPlainObject(document.config.variables, "Testcase config.variables");
    document.config.variables = { ...document.config.variables, ...safeVariables };
    serialized = stringify(document, { lineWidth: 0 });
  } else {
    throw new Error("Workflow context injection supports only YAML and JSON testcases.");
  }
  if (Buffer.byteLength(serialized, "utf8") > MAX_TESTCASE_BYTES) throw new Error("Injected testcase exceeds the 1 MB overlay limit.");

  const overlayPath = path.join(path.dirname(fileReal), "harness-workflow-" + randomUUID() + extension);
  try {
    await writeFile(overlayPath, serialized, { encoding: "utf8", mode: 0o600, flag: "wx" });
  } catch (error) {
    await rm(overlayPath, { force: true }).catch(() => {});
    throw error;
  }
  const createdInfo = await lstat(overlayPath, { bigint: true });
  const createdDigest = createHash("sha256").update(serialized).digest("hex");
  const runId = randomUUID();
  const ownerPath = path.join(path.dirname(fileReal), "harness-workflow-" + runId + ".owner.json");
  const ownerRecord = {
    schemaVersion: 1,
    runId,
    pid: process.pid,
    createdAt: new Date().toISOString(),
    workspace: rootReal,
    overlay: overlayPath,
    file: {
      device: createdInfo.dev.toString(),
      inode: createdInfo.ino.toString(),
      birthtimeNs: createdInfo.birthtimeNs.toString(),
      sha256: createdDigest,
    },
  };
  let ownerHandle;
  try {
    ownerHandle = await open(ownerPath, "wx", 0o600);
    await ownerHandle.writeFile(JSON.stringify(ownerRecord) + "\n", "utf8");
    await ownerHandle.sync();
  } catch (error) {
    await ownerHandle?.close().catch(() => {});
    await rm(ownerPath, { force: true }).catch(() => {});
    await rm(overlayPath, { force: true }).catch(() => {});
    throw error;
  } finally {
    await ownerHandle?.close().catch(() => {});
  }
  validateWorkflowOverlayOwnerRecord(ownerRecord, { workspaceRoot: rootReal, overlayPath });
  const ownerSerialized = JSON.stringify(ownerRecord) + "\n";
  const ownerInfo = await lstat(ownerPath, { bigint: true });
  const verifyOwnerRecord = async () => {
    let currentOwnerInfo;
    try {
      currentOwnerInfo = await lstat(ownerPath, { bigint: true });
    } catch (error) {
      if (error?.code === "ENOENT") {
        throw new Error("Temporary testcase ownership record is missing; refusing to remove the overlay.");
      }
      throw error;
    }
    if (!currentOwnerInfo.isFile() || currentOwnerInfo.isSymbolicLink()
      || currentOwnerInfo.dev !== ownerInfo.dev || currentOwnerInfo.ino !== ownerInfo.ino
      || currentOwnerInfo.birthtimeNs !== ownerInfo.birthtimeNs
      || await readFile(ownerPath, "utf8") !== ownerSerialized) {
      throw new Error("Temporary testcase ownership record was replaced or modified; refusing to remove it.");
    }
  };
  const removeOwnerRecord = async () => {
    await verifyOwnerRecord();
    await rm(ownerPath, { force: true });
  };
  return {
    relative: path.relative(rootReal, overlayPath).split(path.sep).join("/"),
    absolute: overlayPath,
    ownerPath,
    runId,
    cleanup: async () => {
      let currentInfo;
      try {
        currentInfo = await lstat(overlayPath, { bigint: true });
      } catch (error) {
        if (error?.code === "ENOENT") {
          await removeOwnerRecord();
          return;
        }
        throw error;
      }
      if (!currentInfo.isFile() || currentInfo.isSymbolicLink()
        || currentInfo.dev !== createdInfo.dev || currentInfo.ino !== createdInfo.ino
        || currentInfo.birthtimeNs !== createdInfo.birthtimeNs) {
        throw new Error("Temporary testcase overlay was replaced; refusing to remove an unrelated file.");
      }
      const currentContent = await readFile(overlayPath);
      const currentDigest = createHash("sha256").update(currentContent).digest("hex");
      if (currentDigest !== createdDigest) {
        throw new Error("Temporary testcase overlay was modified; refusing to remove changed content.");
      }
      // Verify ownership before touching the overlay: a tampered or missing
      // owner record must leave both files intact for safe manual inspection.
      await verifyOwnerRecord();
      await rm(overlayPath, { force: true });
      await removeOwnerRecord();
    },
  };
}
