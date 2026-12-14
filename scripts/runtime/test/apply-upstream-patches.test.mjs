import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applyFunppyNoneReturnPatch, applyFunpluginPythonPackageCheckPatch, applyFunpluginRetryPatch, applyUpstreamCompatibilityPatches } from "../apply-upstream-patches.mjs";

test("patches CLI validation reporting safely and is idempotent", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-hrp-patch-"));
  try {
    await writeFile(path.join(root, "go.mod"), "module github.com/httprunner/httprunner/v5\n");
    await writeFile(path.join(root, "runner.go"),
      "package hrp\r\nimport \"testing\"\r\nfunc NewRunner(t *testing.T) {\r\n\tif t == nil {\r\n\t\tt = &testing.T{}\r\n\t}\r\n}\r\n" +
      "func runParameters(caseRunner *CaseRunner) error {\r\n\t\tfor it := caseRunner.parametersIterator; it.HasNext(); {\r\n\t\t\tsessionRunner := caseRunner.NewSession()\r\n\t\t\t_, err := sessionRunner.Start(it.Next())\r\n\t\t\tif err != nil { return err }\r\n\t\t}\r\n\t\treturn nil\r\n}\r\n");
    await writeFile(path.join(root, "logger.go"),
      "package hrp\nimport (\n\t\"time\"\n)\nfunc initTimezone() { location, _ := time.LoadLocation(\"Asia/Shanghai\"); _ = time.Now().In(location) }\n");
    const responseFixture = "package hrp\ntype responseObject struct { t *testing.T }\n" +
      "func (v *responseObject) Validate() {\n\tresult := assertFunc(v.t, checkValue, expectValue)\n\tif !result {\n\t\tv.t.Fail()\n\t}\n}\n";
    await writeFile(path.join(root, "step_request_response.go"), responseFixture.replaceAll("\n", "\r\n"));
    await applyUpstreamCompatibilityPatches(root);
    const runner = await readFile(path.join(root, "runner.go"), "utf8");
    const response = await readFile(path.join(root, "step_request_response.go"), "utf8");
    assert.match(runner, /CLI mode keeps a nil testing reporter/);
    const logger = await readFile(path.join(root, "logger.go"), "utf8");
    assert.match(logger, /_ "time\/tzdata"/,
      "the native HttpRunner binary must carry IANA timezone data on Windows");
    assert.doesNotMatch(runner, /t = &testing\.T\{\}/);
    assert.match(runner, /HttpRunner Harness: isolate mutable testcase steps for each parameter iteration/);
    assert.match(runner, /"reflect"/, "the patch must add the reflect import required by concrete step cloning");
    assert.match(runner, /reflect\.New\(stepValue\.Elem\(\)\.Type\(\)\)/);
    assert.match(runner, /copier\.CopyWithOption\(clonedStep\.Interface\(\), originalStep, copier\.Option\{DeepCopy: true\}\)/);
    assert.match(runner, /iterationTestSteps = append\(iterationTestSteps, clonedStep\.Interface\(\)\.\(IStep\)\)/);
    assert.doesNotMatch(runner, /copier\.Copy\(&iterationTestSteps, originalTestSteps\)/);
    assert.match(response, /type validationReporter struct\{\}/);
    assert.match(response, /assertFunc\(reporter, checkValue, expectValue\)/);
    assert.match(response, /if v\.t != nil \{ v\.t\.Fail\(\) \}/);
    await applyUpstreamCompatibilityPatches(root);
    const runnerAfterSecondPass = await readFile(path.join(root, "runner.go"), "utf8");
    assert.equal(runnerAfterSecondPass.match(/HttpRunner Harness: isolate mutable testcase steps for each parameter iteration/g)?.length, 1,
      "parameter iteration isolation marker must be inserted exactly once");
    assert.equal(runnerAfterSecondPass.match(/originalTestSteps := caseRunner\.TestSteps/g)?.length, 1,
      "the pristine testcase steps must be captured exactly once");
    assert.equal((await readFile(path.join(root, "step_request_response.go"), "utf8")).match(/type validationReporter struct\{\}/g).length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses to patch an unrelated Go module", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-hrp-patch-guard-"));
  try {
    await writeFile(path.join(root, "go.mod"), "module example.invalid/other\n");
    await assert.rejects(() => applyUpstreamCompatibilityPatches(root), /unexpected HttpRunner source tree/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});



test("encodes None from Python hooks as JSON null for the Go gRPC client", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-funppy-none-return-"));
  try {
    const sourcePath = path.join(root, "plugin.py");
    await writeFile(sourcePath, `def Call(value):
    if isinstance(value, (int, float)):
        v = str(value).encode("utf-8")
    elif isinstance(value, (str, dict, list)):
        v = json.dumps(value).encode("utf-8")
    else:
        raise Exception(f"Function return type {type(value)} not supported!")
`);
    await applyFunppyNoneReturnPatch(sourcePath);
    const patched = await readFile(sourcePath, "utf8");
    assert.ok(patched.includes("elif value is None:"));
    assert.ok(patched.includes('v = b"null"'));
    assert.ok(patched.includes("encode None as JSON null for void hooks"));
    assert.ok(!patched.includes("elif value is None:\n        elif"));
    await applyFunppyNoneReturnPatch(sourcePath);
    assert.equal((await readFile(sourcePath, "utf8")).split("encode None as JSON null for void hooks").length - 1, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("executes the funplugin Python package import check instead of a quoted string", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-funplugin-python-check-"));
  try {
    const sourcePath = path.join(root, "cmd.go");
    await writeFile(sourcePath, String.raw`package myexec
func AssertPythonPackage(python3 string, pkgName string) {
  out, err := Command(python3, "-c", fmt.Sprintf("\"import %s; print(%s.__version__)\"", pkgName, pkgName)).Output()
  _ = err
}
`);
    await applyFunpluginPythonPackageCheckPatch(sourcePath);
    const patched = await readFile(sourcePath, "utf8");
    assert.ok(patched.includes("fmt.Sprintf(\"import %s; print(%s.__version__)\", pkgName, pkgName)"));
    assert.ok(patched.includes("execute the Python import check as code, not a string literal"));
    assert.ok(!patched.includes("fmt.Sprintf(\"\\\"import"));
    await applyFunpluginPythonPackageCheckPatch(sourcePath);
    assert.equal((await readFile(sourcePath, "utf8")).split("execute the Python import check as code, not a string literal").length - 1, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("recreates the Python plugin command for each startup retry", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-funplugin-patch-"));
  try {
    const sourcePath = path.join(root, "hashicorp_plugin.go");
    const source = `package funplugin
func (p *hashicorpPlugin) startPlugin() error {
  var cmd *exec.Cmd
  if p.option.langType == langTypePython {
    cmd = exec.Command(p.option.python3, p.path)
    p.rpcType = rpcTypeGRPC
  } else {
    cmd = exec.Command(p.path)
    p.rpcType = rpcType(os.Getenv(fungo.PluginTypeEnvName))
    if p.rpcType != rpcTypeRPC { p.rpcType = rpcTypeGRPC }
  }
  cmd.Env = append(os.Environ(), fmt.Sprintf("%s=%s", fungo.PluginTypeEnvName, p.rpcType))
  var err error
  maxRetryCount := 3
  for i := 0; i < maxRetryCount; i++ {
    err = p.tryStartPlugin(cmd, logger)
    if err == nil { return nil }
    time.Sleep(time.Second * time.Duration(i*i))
  }
  logger.Error("failed to start plugin after max retries")
  return errors.Wrap(err, "failed to start plugin after max retries")
}
func (p *hashicorpPlugin) tryStartPlugin(cmd *exec.Cmd, logger hclog.Logger) error {
  _ = &plugin.ClientConfig{
    Cmd: cmd,
    Logger: logger,
    AllowedProtocols: []plugin.Protocol{plugin.ProtocolGRPC},
  }
  return nil
}
`;
    await writeFile(sourcePath, source);
    await applyFunpluginRetryPatch(sourcePath);
    const patched = await readFile(sourcePath, "utf8");
    assert.ok(patched.includes("fresh exec.Cmd for every plugin startup retry"));
    assert.ok(patched.includes("forward Python plugin stderr for startup diagnostics"));
    assert.ok(patched.includes("Stderr: os.Stderr,"), "Python plugin stderr must be forwarded to the host log");
    assert.ok(patched.indexOf("for i := 0; i < maxRetryCount; i++ {") < patched.indexOf("var cmd *exec.Cmd"));
    assert.ok(patched.indexOf("var cmd *exec.Cmd") < patched.indexOf("p.tryStartPlugin(cmd, logger)"));
    assert.ok(patched.indexOf("var cmd *exec.Cmd") > patched.indexOf("for i := 0; i < maxRetryCount; i++ {"));
    await applyFunpluginRetryPatch(sourcePath);
    assert.equal((await readFile(sourcePath, "utf8")).split("fresh exec.Cmd for every plugin startup retry").length - 1, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
