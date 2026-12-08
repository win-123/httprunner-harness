import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseDocument, stringify } from "yaml";

const MAX_TESTCASE_BYTES = 1024 * 1024;
const MAX_CONTEXT_VARIABLES = 100;
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

function cloneJsonValue(value) {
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

  const rootReal = await import("node:fs/promises").then(fs => fs.realpath(workspaceRoot));
  const fileReal = await import("node:fs/promises").then(fs => fs.realpath(testcasePath));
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

  const tempRoot = await mkdtemp(path.join(rootReal, ".harness-workflow-"));
  const overlayPath = path.join(tempRoot, "testcase" + extension);
  try {
    await writeFile(overlayPath, serialized, { encoding: "utf8", mode: 0o600, flag: "wx" });
  } catch (error) {
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  return {
    relative: path.relative(rootReal, overlayPath).split(path.sep).join("/"),
    absolute: overlayPath,
    cleanup: () => rm(tempRoot, { recursive: true, force: true }),
  };
}
