import { access, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import assert from "node:assert/strict";

const requiredFiles = [
  "README.md",
  "NOTICE.md",
  "docs/architecture.md",
  "docs/product-ux.md",
  "docs/httprunner-compatibility.md",
  "docs/roadmap.md",
  "docs/runtime-signing.md",
  "packages/contracts/src/index.ts",
  "plugins/httprunner/README.md",
  "native/desktop-runtime/README.md",
];

for (const file of requiredFiles) {
  await access(new URL(`../${file}`, import.meta.url), constants.R_OK);
}

const pkg = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
assert.equal(pkg.name, "httprunner-harness");
assert.ok(pkg.workspaces.includes("packages/*"));

const contracts = await readFile(
  new URL("../packages/contracts/src/index.ts", import.meta.url),
  "utf8",
);
assert.match(contracts, /interface DesktopRuntime/);
assert.match(contracts, /interface PermissionDecision/);
console.log("HttpRunner Harness workspace structure: OK");
