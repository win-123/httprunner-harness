import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applyFunppyNoneReturnPatch, applyFunpluginPythonPackageCheckPatch, applyFunpluginRetryPatch, applyHttpRunnerConvertErrorPatch, applyHttpRunnerMapKeyPatch, applyHttpRunnerUniqueParametersPatch, applyHttpRunnerBoomerCommandPatch, applyUpstreamCompatibilityPatches } from "../apply-upstream-patches.mjs";

test("patches CLI validation reporting safely and is idempotent", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-hrp-patch-"));
  try {
    await writeFile(path.join(root, "go.mod"), "module github.com/httprunner/httprunner/v5\nrequire github.com/myzhan/boomer v0.0.0-20240201000000-ffeaf6583100\n");
    const cmdDir = path.join(root, "cmd");
    await mkdir(cmdDir, { recursive: true });
    const cliDir = path.join(cmdDir, "cli");
    await mkdir(cliDir, { recursive: true });
    await writeFile(path.join(cliDir, "main.go"), "package main\nfunc addAllCommands() {\n  cmd.RootCmd.AddCommand(cmd.CmdRun)\n}\n");
    const convertDir = path.join(root, "convert");
    await mkdir(convertDir, { recursive: true });
    await writeFile(path.join(convertDir, "to_yaml.go"), `package convert
import "github.com/httprunner/httprunner/v5/internal/builtin"
func (c *TCaseConverter) toYAML() (string, error) {
	yamlPath := c.genOutputPath(suffixYAML)
  _ = builtin.X
  return yamlPath, nil
}
`);
    await writeFile(path.join(convertDir, "from_yaml.go"), `package convert
import (
	"reflect"
)
func LoadYAMLCase(path string) (*hrp.TestCaseDef, error) {
  caseJSON := new(hrp.TestCaseDef)
  err := hrp.LoadFileObject(path, caseJSON)
  if err != nil { return nil, err }
	err = hrp.ConvertCaseCompatibility(caseJSON)
  if err != nil { return nil, err }
  return caseJSON, nil
}
`);
    await writeFile(path.join(cmdDir, "convert.go"), `package cmd
import "github.com/pkg/errors"
func convertCase(caseConverter *TCaseConverter, file string, fromType FromType, outputType OutputType) error {
			if err := caseConverter.Convert(file, fromType, outputType); err != nil {
				log.Error().Err(err).Str("path", file).
					Str("outputType", outputType.String()).
					Msg("convert case failed")
			}
			return nil
}
`);
    await writeFile(path.join(root, "parameters.go"), `package hrp
import (
  "math/rand"
)
func newParametersIterator(parameters map[string]Parameters, config *TParamsConfig) *ParametersIterator {
  if len(parameters) == 0 { return iterator }
  parametersList := make([]Parameters, 0)
  for paramName := range parameters {
    strategy := config.Strategies[paramName]
    // group parameters by pick order strategy
  }
  iterator.sequentialParameters = GenCartesianProduct(parametersList)
  return iterator
}
type ParametersIterator struct {}
`);
    await writeFile(path.join(root, "runner.go"),
      "package hrp\r\nimport \"fmt\"\r\nimport \"testing\"\r\nimport \"os/signal\"\r\nfunc NewRunner(t *testing.T) {\r\n\tif t == nil {\r\n\t\tt = &testing.T{}\r\n\t}\r\n}\r\n" +
      "func runParameters(caseRunner *CaseRunner) error {\r\n\t\tfor it := caseRunner.parametersIterator; it.HasNext(); {\r\n\t\t\tsessionRunner := caseRunner.NewSession()\r\n\t\t\t_, err := sessionRunner.Start(it.Next())\r\n\t\t\tif err != nil { return err }\r\n\t\t}\r\n\t\treturn nil\r\n}\r\n" +
      "type fixtureCase struct { Payload interface{} }\r\nfunc (c *fixtureCase) Dump2JSON(path string) error { return nil }\r\n// saveJSONCase saves the original JSON case content to the results directory\r\nfunc saveJSONCase(casePath string) error {\r\n\ttestCase := &fixtureCase{}\r\n\tjsonCasePath := casePath\r\n\tvar err error\r\n\terr = testCase.Dump2JSON(jsonCasePath)\r\n\treturn err\r\n}\r\n");
    await writeFile(path.join(root, "parser.go"), `package hrp
import "fmt"
func (p *Parser) Parse(raw interface{}, variablesMapping map[string]interface{}) (interface{}, error) {
  for _, k := range reflect.ValueOf(raw).MapKeys() {
    parsedKey, err := p.ParseString(k.String(), variablesMapping)
    if err != nil { return raw, err }
    _ = parsedKey
  }
  return raw, nil
}
`);
    await writeFile(path.join(root, "logger.go"),
      "package hrp\nimport (\n\t\"time\"\n)\nfunc initTimezone() { location, _ := time.LoadLocation(\"Asia/Shanghai\"); _ = time.Now().In(location) }\n");
    const responseFixture = "package hrp\ntype responseObject struct { t *testing.T }\n" +
      "func (v *responseObject) Validate() {\n\tresult := assertFunc(v.t, checkValue, expectValue)\n\tif !result {\n\t\tv.t.Fail()\n\t}\n}\n";
    await writeFile(path.join(root, "step_request_response.go"), responseFixture.replaceAll("\n", "\r\n"));
    await applyUpstreamCompatibilityPatches(root);
    const runner = await readFile(path.join(root, "runner.go"), "utf8");
    const response = await readFile(path.join(root, "step_request_response.go"), "utf8");
    const boomCommand = await readFile(path.join(cmdDir, "boom.go"), "utf8");
    const cliMain = await readFile(path.join(cliDir, "main.go"), "utf8");
    assert.match(boomCommand, /embedded Boomer command/);
    assert.match(boomCommand, /boomer\.NewStandaloneBoomer/);
    assert.match(boomCommand, /hrp\.NewRunner\(nil\)\.SetClientTransport/);
    assert.match(boomCommand, /HTTPRUNNER_BOOMER_METRICS/);
    assert.match(cliMain, /cmd\.RootCmd\.AddCommand\(cmd\.CmdBoom\)/);
    assert.match(runner, /CLI mode keeps a nil testing reporter/);
    assert.match(runner, /normalize YAML map keys before JSON testcase persistence/);
    assert.match(runner, /reflect\.ValueOf\(testCase\)\.Elem\(\)\.Set\(normalizeYAMLMapKeys/);
    assert.match(runner, /reflect\.TypeOf\(map\[string\]interface\{\}\{\}\)/);
    assert.match(runner, /fmt\.Sprint\(iter\.Key\(\)\.Interface\(\)\)/);
    const yamlConverter = await readFile(path.join(convertDir, "to_yaml.go"), "utf8");
    assert.match(yamlConverter, /case hrp\.Validator:/,
      "JSON numeric expectations must be normalized after compatibility conversion wraps validators in hrp.Validator");
    assert.match(yamlConverter, /item\.Expect = normalizeJSONNumberForYAML\(item\.Expect\)/);
    assert.match(yamlConverter, /hrp "github\.com\/httprunner\/httprunner\/v5"/);
    const convertCommand = await readFile(path.join(cmdDir, "convert.go"), "utf8");
    assert.match(convertCommand, /propagate testcase conversion errors to the CLI exit status/);
    assert.match(convertCommand, /return errors\.Wrapf\(err, "convert case failed: %s", file\)/);
    const logger = await readFile(path.join(root, "logger.go"), "utf8");
    assert.match(logger, /_ "time\/tzdata"/,
      "the native HttpRunner binary must carry IANA timezone data on Windows");
    assert.doesNotMatch(runner, /t = &testing\.T\{\}/);
    assert.match(runner, /HttpRunner Harness: isolate mutable testcase steps for each parameter iteration/);
    assert.match(runner, /"reflect"/, "the patch must add the reflect import required by concrete step cloning");
    assert.match(runner, /StopSignalNotifications\(\)/);
    assert.match(runner, /signal\.Stop\(r\.interruptSignal\)/);
    const uniquePatch = await readFile(path.join(root, "parameters.go"), "utf8");
    assert.match(uniquePatch, /rand\.Shuffle\(len\(iterator\.sequentialParameters\)/);
    assert.match(uniquePatch, /iterator\.Limit = len\(iterator\.sequentialParameters\)/);
    assert.match(runner, /reflect\.New\(stepValue\.Elem\(\)\.Type\(\)\)/);
    assert.match(runner, /copier\.CopyWithOption\(clonedStep\.Interface\(\), originalStep, copier\.Option\{DeepCopy: true\}\)/);
    assert.match(runner, /iterationTestSteps = append\(iterationTestSteps, clonedStep\.Interface\(\)\.\(IStep\)\)/);
    assert.doesNotMatch(runner, /copier\.Copy\(&iterationTestSteps, originalTestSteps\)/);
    assert.match(response, /type validationReporter struct\{\}/);
    assert.match(response, /assertFunc\(reporter, checkValue, expectValue\)/);
    assert.match(response, /if v\.t != nil \{ v\.t\.Fail\(\) \}/);
    await applyUpstreamCompatibilityPatches(root);
    const boomCommandAfterSecondPass = await readFile(path.join(cmdDir, "boom.go"), "utf8");
    const cliMainAfterSecondPass = await readFile(path.join(cliDir, "main.go"), "utf8");
    assert.equal(boomCommandAfterSecondPass.split("embedded Boomer command").length - 1, 1);
    assert.equal(cliMainAfterSecondPass.split("cmd.RootCmd.AddCommand(cmd.CmdBoom)").length - 1, 1);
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

test("patches unique parameter iteration to shuffle without replacement and cap over-limit runs", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-hrp-unique-"));
  try {
    const sourcePath = path.join(root, "parameters.go");
    await writeFile(sourcePath, `package hrp
func InitParametersIterator() *ParametersIterator { var iterator *ParametersIterator; return iterator }
func unrelatedParameterHelper() { parametersList := make([]Parameters, 0); _ = parametersList }
import (
  "math/rand"
)
func newParametersIterator(parameters map[string]Parameters, config *TParamsConfig) *ParametersIterator {
  iterator := &ParametersIterator{}
  if len(parameters) == 0 { return iterator }
  parametersList := make([]Parameters, 0)
  for paramName := range parameters {
    strategy := config.Strategies[paramName]
    // group parameters by pick order strategy
  }
  iterator.sequentialParameters = GenCartesianProduct(parametersList)
  return iterator
}
type ParametersIterator struct {}
`);
    await applyHttpRunnerUniqueParametersPatch(sourcePath);
    const patched = await readFile(sourcePath, "utf8");
    assert.match(patched, /uniqueOrder := config != nil && config\.PickOrder == pickOrderUnique/);
    assert.ok(patched.indexOf("uniqueOrder := config != nil") > patched.indexOf("func newParametersIterator("), "uniqueOrder must be initialized at the start of the iterator builder");
    assert.ok(patched.indexOf("uniqueOrder := config != nil") < patched.indexOf("if len(parameters) == 0"), "uniqueOrder must be initialized before early returns");
    assert.match(patched, /strategy\.PickOrder == pickOrderUnique/);
    assert.match(patched, /rand\.Shuffle\(len\(iterator\.sequentialParameters\)/);
    assert.match(patched, /iterator\.Limit = len\(iterator\.sequentialParameters\)/);
    assert.match(patched, /if uniqueOrder && len\(iterator\.sequentialParameters\) > 0 && iterator\.Limit > len\(iterator\.sequentialParameters\)/,
      "all-random overrides have no sequential combinations and must retain their configured iteration limit");
    assert.ok(patched.indexOf("if uniqueOrder && len(iterator.sequentialParameters) > 0 && iterator.Limit") > patched.indexOf("func newParametersIterator("), "the limit clamp must be scoped to the iterator builder, not the earlier initializer");
    assert.ok(patched.indexOf("if uniqueOrder && len(iterator.sequentialParameters) > 0 && iterator.Limit") > patched.indexOf("iterator.sequentialParameters = GenCartesianProduct(parametersList)"), "the limit clamp must follow Cartesian-product generation");
    assert.ok(patched.indexOf("if uniqueOrder && len(iterator.sequentialParameters) > 0 && iterator.Limit") < patched.lastIndexOf("return iterator"), "the limit clamp must precede the final iterator return, not an early return");
    assert.ok(patched.indexOf("if uniqueOrder && len(iterator.sequentialParameters) > 0 && iterator.Limit") < patched.indexOf("type ParametersIterator struct"), "the limit clamp must remain inside newParametersIterator");
    assert.match(patched, /implement unique parameter iteration without replacement/);
    await applyHttpRunnerUniqueParametersPatch(sourcePath);
    assert.equal((await readFile(sourcePath, "utf8")).split("implement unique parameter iteration without replacement").length - 1, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("parses interface-backed YAML map keys using their actual string value", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-hrp-map-keys-"));
  try {
    const sourcePath = path.join(root, "parser.go");
    await writeFile(sourcePath, `package hrp
import "fmt"
func (p *Parser) Parse(raw interface{}, variablesMapping map[string]interface{}) (interface{}, error) {
  for _, k := range reflect.ValueOf(raw).MapKeys() {
    parsedKey, err := p.ParseString(k.String(), variablesMapping)
    if err != nil { return raw, err }
    _ = parsedKey
  }
  return raw, nil
}
`);
    await applyHttpRunnerMapKeyPatch(sourcePath);
    const patched = await readFile(sourcePath, "utf8");
    assert.match(patched, /stringify interface-backed YAML map keys before variable parsing/);
    assert.match(patched, /p\.ParseString\(fmt\.Sprint\(k\.Interface\(\)\), variablesMapping\)/);
    await applyHttpRunnerMapKeyPatch(sourcePath);
    assert.equal((await readFile(sourcePath, "utf8")).split("stringify interface-backed YAML map keys before variable parsing").length - 1, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("propagates HttpRunner testcase conversion errors to a non-zero CLI exit", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-hrp-convert-errors-"));
  try {
    const sourcePath = path.join(root, "convert.go");
    await writeFile(sourcePath, `package cmd
import "github.com/pkg/errors"
func convertCase(caseConverter *TCaseConverter, file string, fromType FromType, outputType OutputType) error {
			if err := caseConverter.Convert(file, fromType, outputType); err != nil {
				log.Error().Err(err).Str("path", file).
					Str("outputType", outputType.String()).
					Msg("convert case failed")
			}
			return nil
}
`);
    await applyHttpRunnerConvertErrorPatch(sourcePath);
    const patched = await readFile(sourcePath, "utf8");
    assert.match(patched, /propagate testcase conversion errors to the CLI exit status/);
    assert.match(patched, /return errors\.Wrapf\(err, "convert case failed: %s", file\)/);
    assert.doesNotMatch(patched, /Msg\("convert case failed"\)/);
    await applyHttpRunnerConvertErrorPatch(sourcePath);
    assert.equal((await readFile(sourcePath, "utf8")).split("propagate testcase conversion errors to the CLI exit status").length - 1, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("fails closed when the pinned convert implementation drifts", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-hrp-convert-drift-"));
  try {
    const sourcePath = path.join(root, "convert.go");
    await writeFile(sourcePath, `package cmd
func convertCase() error {
  if err := caseConverter.Convert(file, fromType, outputType); err != nil {
    return nil
  }
  return nil
}
`);
    await assert.rejects(
      () => applyHttpRunnerConvertErrorPatch(sourcePath),
      /CmdConvert error handling changed; refusing an unreviewed patch/
    );
    assert.equal(await readFile(sourcePath, "utf8"), `package cmd
func convertCase() error {
  if err := caseConverter.Convert(file, fromType, outputType); err != nil {
    return nil
  }
  return nil
}
`, "a drifted upstream source must remain untouched");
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



test("patches the installed funppy package so void Python hooks return JSON null", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-funppy-none-return-"));
  const myexec = path.join(root, "myexec");
  try {
    await mkdir(myexec, { recursive: true });
    await writeFile(path.join(myexec, "cmd.go"), `package myexec
func RunShell(shellString string) (exitCode int, err error) { return 0, nil }
`);
    for (const file of ["cmd_uixt.go", "cmd_windows.go"]) {
      await writeFile(path.join(myexec, file), `package myexec
func ensurePython3Venv(venv string, packages ...string) (python3 string, err error) {
  for _, pkg := range packages { _ = pkg }
  return python3, nil
}
`);
    }
    await applyFunppyNoneReturnPatch(root);
    const cmd = await readFile(path.join(myexec, "cmd.go"), "utf8");
    assert.ok(cmd.includes("func patchFunppyNoneReturn(python3 string) error"));
    assert.ok(cmd.includes("import funppy.plugin"));
    assert.ok(cmd.includes('v = b"null"'));
    assert.ok(cmd.includes("Function return type {type(value)} not supported!"), "the patch must preserve funppy's actual unsupported-return branch");
    assert.ok(cmd.includes("elif value is None:"), "the None case must be inserted before the existing unsupported-return branch");
    assert.ok(cmd.includes("old_single") && cmd.includes("new_single"), "the patch must support PyPI funppy source using single-quoted strings");
    assert.ok(cmd.includes("old in source") && cmd.includes("old_single in source"), "the patch must select the matching upstream source shape without weakening its guard");
    assert.ok(cmd.includes("patch the installed funppy package to support void hooks"));
    for (const file of ["cmd_uixt.go", "cmd_windows.go"]) {
      const source = await readFile(path.join(myexec, file), "utf8");
      assert.ok(source.includes("patchFunppyNoneReturn(python3)"));
      assert.ok(source.includes("ensure void Python hooks work with the installed funppy package"));
    }
    await applyFunppyNoneReturnPatch(root);
    assert.equal((await readFile(path.join(myexec, "cmd.go"), "utf8")).split("func patchFunppyNoneReturn").length - 1, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checks Python plugin package availability through importlib metadata", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-funplugin-python-check-"));
  try {
    const sourcePath = path.join(root, "cmd.go");
    await writeFile(sourcePath, String.raw`package myexec
func AssertPythonPackage(python3 string, pkgName, pkgVersion string) error {
  out, err := Command(python3, "-c", fmt.Sprintf("\\\\"import %s; print(%s.__version__)\\\\"", pkgName, pkgName)).Output()
  if err != nil { return fmt.Errorf("python package %s not found", pkgName) }
  return nil
}
func InstallPythonPackage(python3 string, pkgName string) error { return nil }
`);
    await applyFunpluginPythonPackageCheckPatch(sourcePath);
    const patched = await readFile(sourcePath, "utf8");
    assert.ok(patched.includes("check installed Python packages through importlib metadata"));
    assert.ok(patched.includes("import importlib.metadata as m, importlib.util, sys"));
    assert.ok(patched.includes("importlib.util.find_spec(name)"));
    assert.ok(patched.includes("m.version(name)"));
    assert.ok(patched.includes('Command(python3, "-c", script, pkgName, pkgVersion)'),
      "package verification must pass Python arguments without shell quoting");
    assert.ok(!patched.includes(".__version__"), "package checks must not read module __version__ attributes");
    await applyFunpluginPythonPackageCheckPatch(sourcePath);
    assert.equal((await readFile(sourcePath, "utf8")).split("check installed Python packages through importlib metadata").length - 1, 1);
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