import test from "node:test";
import assert from "node:assert/strict";
import { PYTHON_RUNTIME_MANIFEST, getPythonRuntimeArtifact, validatePythonRuntimeManifest } from "../src/python-runtime.mjs";

test("pins CPython 3.11 runtime artifacts for all supported Windows and macOS architectures", () => {
  assert.equal(validatePythonRuntimeManifest(PYTHON_RUNTIME_MANIFEST), PYTHON_RUNTIME_MANIFEST);
  for (const [platform, arch] of [["darwin", "x64"], ["darwin", "arm64"], ["win32", "x64"], ["win32", "arm64"]]) {
    const artifact = getPythonRuntimeArtifact(platform, arch);
    assert.equal(artifact.version, "3.11.18");
    assert.equal(artifact.sha256.length, 64);
    assert.ok(artifact.url.startsWith("https://"));
    assert.ok(artifact.size > 20 * 1024 * 1024);
  }
});

test("rejects malformed, untrusted, or incomplete Python runtime metadata", () => {
  assert.throws(() => validatePythonRuntimeManifest(null), /Invalid managed Python runtime manifest/);
  assert.throws(() => getPythonRuntimeArtifact("linux", "x64"), /No managed Python runtime published/);
  const badDigest = structuredClone(PYTHON_RUNTIME_MANIFEST);
  badDigest.artifacts["darwin-x64"].sha256 = "not-a-digest";
  assert.throws(() => validatePythonRuntimeManifest(badDigest), /Invalid managed Python runtime artifact/);
  const insecureUrl = structuredClone(PYTHON_RUNTIME_MANIFEST);
  insecureUrl.artifacts["win32-x64"].url = "http://example.invalid/python.tar.gz";
  assert.throws(() => validatePythonRuntimeManifest(insecureUrl), /Invalid managed Python runtime artifact/);
  const missingTarget = structuredClone(PYTHON_RUNTIME_MANIFEST);
  delete missingTarget.artifacts["win32-arm64"];
  assert.throws(() => validatePythonRuntimeManifest(missingTarget), /Invalid managed Python runtime artifact/);
  const badVersion = structuredClone(PYTHON_RUNTIME_MANIFEST);
  badVersion.version = "3.12.0";
  assert.throws(() => validatePythonRuntimeManifest(badVersion), /Invalid managed Python runtime manifest/);
  const wrongAsset = structuredClone(PYTHON_RUNTIME_MANIFEST);
  wrongAsset.artifacts["darwin-x64"].url = wrongAsset.artifacts["darwin-x64"].url.replace("x86_64-apple-darwin", "aarch64-apple-darwin");
  assert.throws(() => validatePythonRuntimeManifest(wrongAsset), /Invalid managed Python runtime artifact/);
  const extraTarget = structuredClone(PYTHON_RUNTIME_MANIFEST);
  extraTarget.artifacts["linux-x64"] = { ...extraTarget.artifacts["win32-x64"] };
  assert.throws(() => validatePythonRuntimeManifest(extraTarget), /unsupported target/);
});
