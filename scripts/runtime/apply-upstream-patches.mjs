import { chmod, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXPECTED_MODULE = "module github.com/httprunner/httprunner/v5";

export async function applyFunpluginRetryPatch(sourcePath) {
  let source = (await readFile(sourcePath, "utf8")).replace(/\r\n/g, "\n");
  const marker = "// HttpRunner Harness: create a fresh exec.Cmd for every plugin startup retry.";
  const stderrMarker = "// HttpRunner Harness: forward Python plugin stderr for startup diagnostics.";
  if (source.includes(marker) && source.includes(stderrMarker)) return { funpluginPatched: true };
  const start = source.indexOf("func (p *hashicorpPlugin) startPlugin() error {");
  const end = source.indexOf("\nfunc (p *hashicorpPlugin) tryStartPlugin", start);
  if (start < 0 || end < 0) throw new Error("Pinned funplugin startPlugin implementation changed; refusing an unreviewed patch.");
  const replacement = `func (p *hashicorpPlugin) startPlugin() error {
  var err error
  maxRetryCount := 3
  for i := 0; i < maxRetryCount; i++ {
    // HttpRunner Harness: create a fresh exec.Cmd for every plugin startup retry.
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
    err = p.tryStartPlugin(cmd, logger)
    if err == nil { return nil }
    if p.client != nil { p.client.Kill() }
    time.Sleep(time.Second * time.Duration(i*i))
  }
  logger.Error("failed to start plugin after max retries")
  return errors.Wrap(err, "failed to start plugin after max retries")
}
`;
  source = source.slice(0, start) + replacement + source.slice(end);
  const clientConfigStart = source.indexOf("func (p *hashicorpPlugin) tryStartPlugin");
  const clientConfigSource = clientConfigStart >= 0 ? source.slice(clientConfigStart) : "";
  const loggerOffset = clientConfigSource.indexOf("Logger: logger,");
  if (clientConfigStart < 0 || loggerOffset < 0) {
    throw new Error("Pinned funplugin ClientConfig changed; cannot forward Python plugin stderr.");
  }
  const loggerOption = clientConfigStart + loggerOffset;
  const lineStart = source.lastIndexOf("\n", loggerOption) + 1;
  const indent = source.slice(lineStart, loggerOption);
  const loggerLine = "Logger: logger,";
  source = source.slice(0, loggerOption) +
    loggerLine + "\n" + indent + stderrMarker + "\n" + indent + "Stderr: os.Stderr," +
    source.slice(loggerOption + loggerLine.length);
  await chmod(sourcePath, 0o644);
  await writeFile(sourcePath, source, "utf8");
  return { funpluginPatched: true };
}

export async function applyFunpluginPythonPackageCheckPatch(sourcePath) {
  let source = (await readFile(sourcePath, "utf8")).replace(/\r\n/g, "\n");
  const marker = "// HttpRunner Harness: check installed Python packages through importlib metadata.";
  if (source.includes(marker)) return { pythonPackageCheckPatched: true };
  const start = source.indexOf("func AssertPythonPackage(python3 string, pkgName, pkgVersion string) error {");
  const end = source.indexOf("\nfunc InstallPythonPackage", start);
  if (start < 0 || end < 0) {
    throw new Error("Pinned funplugin AssertPythonPackage implementation changed; refusing an unreviewed patch.");
  }
  const patched = `func AssertPythonPackage(python3 string, pkgName, pkgVersion string) error {
  // HttpRunner Harness: check installed Python packages through importlib metadata.
  // Some packages do not expose __version__; distribution metadata is authoritative.
  script := "import importlib.metadata as m, importlib.util, sys; name=sys.argv[1]; version=sys.argv[2]; spec=importlib.util.find_spec(name); sys.exit(1) if spec is None else None; sys.exit(0) if not version else sys.exit(0 if m.version(name) == version else 2)"
  cmd := Command(python3, "-c", script, pkgName, pkgVersion)
  out, err := cmd.CombinedOutput()
  if err != nil {
    return fmt.Errorf("python package %s not found or version mismatch: %s", pkgName, strings.TrimSpace(string(out)))
  }
  if pkgVersion == "" {
    logger.Info("python package is ready", "name", pkgName)
  } else {
    logger.Info("python package is ready", "name", pkgName, "version", pkgVersion)
  }
  return nil
}
`;
  source = source.slice(0, start) + patched + source.slice(end);
  await chmod(sourcePath, 0o644);
  await writeFile(sourcePath, source, "utf8");
  return { pythonPackageCheckPatched: true };
}
export async function applyFunppyNoneReturnPatch(moduleDir) {
  const cmdPath = path.join(moduleDir, "myexec", "cmd.go");
  let cmdSource = (await readFile(cmdPath, "utf8")).replace(/\r\n/g, "\n");
  const goMarker = "// HttpRunner Harness: patch the installed funppy package to support void hooks.";
  if (!cmdSource.includes(goMarker)) {
    const anchor = "func RunShell(shellString string) (exitCode int, err error) {";
    if (!cmdSource.includes(anchor)) throw new Error("Pinned funplugin cmd.go changed; cannot add installed funppy compatibility patch.");
    const goHelper = "func patchFunppyNoneReturn(python3 string) error {\n  script := `import importlib.util\nif importlib.util.find_spec(\"funppy\") is None:\n    raise SystemExit(0)\nimport pathlib\nimport funppy.plugin\npackage_file = pathlib.Path(funppy.plugin.__file__)\nsource = package_file.read_text(encoding=\"utf-8\")\nmarker = \"# HttpRunner Harness: encode None as JSON null for void hooks.\"\nif marker not in source:\n    old = '''        elif isinstance(value, (str, dict, list)):\n            v = json.dumps(value).encode(\"utf-8\")\n        else:\n            raise Exception(f\"Function return type {type(value)} not supported!\")'''\n    new = '''        elif isinstance(value, (str, dict, list)):\n            v = json.dumps(value).encode(\"utf-8\")\n        elif value is None:\n            # HttpRunner Harness: encode None as JSON null for void hooks.\n            v = b\"null\"\n        else:\n            raise Exception(f\"Function return type {type(value)} not supported!\")'''\n    old_single = \"\"\"        elif isinstance(value, (str, dict, list)):\n            v = json.dumps(value).encode('utf-8')\n        else:\n            raise Exception(f'Function return type {type(value)} not supported!')\"\"\"\n    new_single = \"\"\"        elif isinstance(value, (str, dict, list)):\n            v = json.dumps(value).encode('utf-8')\n        elif value is None:\n            # HttpRunner Harness: encode None as JSON null for void hooks.\n            v = b\"null\"\n        else:\n            raise Exception(f'Function return type {type(value)} not supported!')\"\"\"\n    if old in source:\n        source = source.replace(old, new, 1)\n    elif old_single in source:\n        source = source.replace(old_single, new_single, 1)\n    else:\n        raise SystemExit(\"funppy Call return handling changed; refusing compatibility patch\")\n    package_file.write_text(source, encoding=\"utf-8\")\n`\n  cmd := Command(python3, \"-c\", script)\n  output, err := cmd.CombinedOutput()\n  if err != nil {\n    return fmt.Errorf(\"patch installed funppy None return handling: %w: %s\", err, string(output))\n  }\n  return nil\n}\n";
    cmdSource = cmdSource.replace(anchor, goHelper + anchor);
    const helperIndex = cmdSource.indexOf("func patchFunppyNoneReturn");
    cmdSource = cmdSource.slice(0, helperIndex) + goMarker + "\n" + cmdSource.slice(helperIndex);
    await chmod(cmdPath, 0o644);
    await writeFile(cmdPath, cmdSource, "utf8");
  }

  for (const platformFile of ["cmd_uixt.go", "cmd_windows.go"]) {
    const filePath = path.join(moduleDir, "myexec", platformFile);
    let source = (await readFile(filePath, "utf8")).replace(/\r\n/g, "\n");
    const callMarker = "// HttpRunner Harness: ensure void Python hooks work with the installed funppy package.";
    if (source.includes(callMarker)) continue;
    const returnLine = source.match(/^([ \t]*)return python3, nil$/m);
    if (!returnLine) throw new Error("Pinned funplugin " + platformFile + " changed; cannot patch installed funppy package.");
    const indent = returnLine[1];
    const insertion = indent + callMarker + "\n" +
      indent + "if err := patchFunppyNoneReturn(python3); err != nil {\n" +
      indent + "\treturn \"\", err\n" +
      indent + "}\n" +
      returnLine[0];
    source = source.replace(returnLine[0], insertion);
    await chmod(filePath, 0o644);
    await writeFile(filePath, source, "utf8");
  }
  return { noneReturnPatched: true };
}
async function patchPinnedFunpluginModule(sourceRoot) {
  // Ask Go to download and describe the exact pinned module. Unlike `go list -m`, this
  // works even when the module is absent from the current platform's build list.
  const moduleOutput = execFileSync("go", ["mod", "download", "-json", "github.com/httprunner/funplugin@v0.5.5"], {
    cwd: path.resolve(sourceRoot),
    encoding: "utf8"
  });
  const moduleInfo = JSON.parse(moduleOutput);
  const moduleDir = moduleInfo.Dir;
  if (!moduleDir) throw new Error("Go did not resolve the pinned funplugin@v0.5.5 module directory: " + moduleOutput);
  const sourcePath = path.join(moduleDir, "hashicorp_plugin.go");
  await applyFunpluginRetryPatch(sourcePath);
  await applyFunpluginPythonPackageCheckPatch(path.join(moduleDir, "myexec", "cmd.go"));
  await applyFunppyNoneReturnPatch(moduleDir);
}



export async function applyHttpRunnerUniqueParametersPatch(sourcePath) {
  let source = (await readFile(sourcePath, "utf8")).replace(/\r\n/g, "\n");
  const marker = "// HttpRunner Harness: implement unique parameter iteration without replacement.";
  if (source.includes(marker)) return { uniqueParametersPatched: true };

  const functionStart = source.indexOf("func newParametersIterator(");
  const functionEnd = source.indexOf("\ntype ParametersIterator struct", functionStart);
  if (functionStart < 0 || functionEnd < 0) {
    throw new Error("Pinned HttpRunner newParametersIterator boundaries changed; refusing an unscoped patch.");
  }
  let body = source.slice(functionStart, functionEnd);
  const signatureEnd = body.indexOf("{");
  if (signatureEnd < 0) throw new Error("Pinned HttpRunner iterator builder signature changed.");
  body = body.slice(0, signatureEnd + 1) +
    "\n\tuniqueOrder := config != nil && config.PickOrder == pickOrderUnique" +
    body.slice(signatureEnd + 1);

  const strategyAnchor = body.match(/^([ \t]*)\/\/ group parameters by pick order strategy[ \t]*$/m);
  if (!strategyAnchor) {
    throw new Error("Pinned HttpRunner parameter strategy grouping changed; cannot patch unique strategy.");
  }
  body = body.replace(strategyAnchor[0],
    strategyAnchor[1] + "if strategy.PickOrder == pickOrderUnique { uniqueOrder = true }\n" + strategyAnchor[0]);

  const productAnchor = body.match(/^([ \t]*)iterator\.sequentialParameters = GenCartesianProduct\(parametersList\)[ \t]*$/m);
  if (!productAnchor) {
    throw new Error("Pinned HttpRunner Cartesian-product initialization changed; cannot patch unique strategy.");
  }
  body = body.replace(productAnchor[0],
    productAnchor[0] + "\n" +
    productAnchor[1] + "if uniqueOrder && len(iterator.sequentialParameters) > 1 {\n" +
    productAnchor[1] + "\t// HttpRunner Harness: implement unique parameter iteration without replacement.\n" +
    productAnchor[1] + "\trand.Shuffle(len(iterator.sequentialParameters), func(i, j int) {\n" +
    productAnchor[1] + "\t\titerator.sequentialParameters[i], iterator.sequentialParameters[j] = iterator.sequentialParameters[j], iterator.sequentialParameters[i]\n" +
    productAnchor[1] + "\t})\n" +
    productAnchor[1] + "}");

  const returnMatches = [...body.matchAll(/^([ \t]*)return iterator[ \t]*$/gm)];
  const returnMatch = returnMatches.at(-1);
  if (!returnMatch) {
    throw new Error("Pinned HttpRunner newParametersIterator return statement changed; cannot cap unique iterations.");
  }
  body = body.slice(0, returnMatch.index) +
    returnMatch[1] + "if uniqueOrder && len(iterator.sequentialParameters) > 0 && iterator.Limit > len(iterator.sequentialParameters) {\n" +
    returnMatch[1] + "\titerator.Limit = len(iterator.sequentialParameters)\n" +
    returnMatch[1] + "}\n" + body.slice(returnMatch.index);

  source = source.slice(0, functionStart) + body + source.slice(functionEnd);
  if (!/^\s*"math\/rand"\s*$/m.test(source)) {
    const imports = source.match(/import \([\s\S]*?\n\)/);
    if (!imports) throw new Error("Pinned HttpRunner parameters.go imports changed; cannot add math/rand.");
    source = source.replace(imports[0], imports[0].replace(/\n\)/, '\n\t"math/rand"\n)'));
  }
  await writeFile(sourcePath, source, "utf8");
  return { uniqueParametersPatched: true };
}

export async function applyHttpRunnerConvertErrorPatch(sourcePath) {
  let source = (await readFile(sourcePath, "utf8")).replace(/\r\n/g, "\n");
  const marker = "// HttpRunner Harness: propagate testcase conversion errors to the CLI exit status.";
  if (source.includes(marker)) return { convertErrorsPropagated: true };
  const oldBlock = [
    "if err := caseConverter.Convert(file, fromType, outputType); err != nil {",
    "\t\t\t\tlog.Error().Err(err).Str(\"path\", file).",
    "\t\t\t\t\tStr(\"outputType\", outputType.String()).",
    "\t\t\t\t\tMsg(\"convert case failed\")",
    "\t\t\t}"
  ].join("\n");
  if (!source.includes(oldBlock)) {
    throw new Error("Pinned HttpRunner CmdConvert error handling changed; refusing an unreviewed patch.");
  }
  const newBlock = [
    "if err := caseConverter.Convert(file, fromType, outputType); err != nil {",
    "\t\t\t\t" + marker,
    "\t\t\t\treturn errors.Wrapf(err, \"convert case failed: %s\", file)",
    "\t\t\t}"
  ].join("\n");
  source = source.replace(oldBlock, newBlock);
  await writeFile(sourcePath, source, "utf8");
  return { convertErrorsPropagated: true };
}

export async function applyHttpRunnerMapKeyPatch(sourcePath) {
  let source = (await readFile(sourcePath, "utf8")).replace(/\r\n/g, "\n");
  const marker = "// HttpRunner Harness: stringify interface-backed YAML map keys before variable parsing.";
  if (source.includes(marker)) return { mapKeyParsingPatched: true };
  const oldLine = "parsedKey, err := p.ParseString(k.String(), variablesMapping)";
  if (!source.includes(oldLine)) {
    throw new Error("Pinned HttpRunner Parser.Parse map-key implementation changed; refusing an unreviewed patch.");
  }
  source = source.replace(oldLine,
    marker + "\n\t\t\tparsedKey, err := p.ParseString(fmt.Sprint(k.Interface()), variablesMapping)");
  await writeFile(sourcePath, source, "utf8");
  return { mapKeyParsingPatched: true };
}

export async function applyHttpRunnerJSONNumberYAMLPatch(sourcePath) {
  let source = (await readFile(sourcePath, "utf8")).replace(/\r\n/g, "\n");
  const marker = "// HttpRunner Harness: preserve JSON numeric validator expectations when converting to YAML.";
  if (source.includes(marker)) return { jsonNumberYAMLPatched: true };
  const oldImport = 'import "github.com/httprunner/httprunner/v5/internal/builtin"';
  if (!source.includes(oldImport)) throw new Error("Pinned HttpRunner convert/to_yaml.go imports changed; refusing an unreviewed patch.");
  source = source.replace(oldImport, 'import (\n\t"encoding/json"\n\thrp "github.com/httprunner/httprunner/v5"\n\t"github.com/httprunner/httprunner/v5/internal/builtin"\n)');
  const oldFunc = 'func (c *TCaseConverter) toYAML() (string, error) {\n\tyamlPath := c.genOutputPath(suffixYAML)';
  if (!source.includes(oldFunc)) throw new Error("Pinned HttpRunner TCaseConverter.toYAML implementation changed.");
  const helper = `func normalizeJSONNumberForYAML(value interface{}) interface{} {
  switch item := value.(type) {
  case json.Number:
    if integer, err := item.Int64(); err == nil { return integer }
    if decimal, err := item.Float64(); err == nil { return decimal }
    return item.String()
  case hrp.Validator:
    item.Expect = normalizeJSONNumberForYAML(item.Expect)
    return item
  case *hrp.Validator:
    if item == nil { return nil }
    item.Expect = normalizeJSONNumberForYAML(item.Expect)
    return item
  case map[string]interface{}:
    for key, nested := range item { item[key] = normalizeJSONNumberForYAML(nested) }
    return item
  case []interface{}:
    for index, nested := range item { item[index] = normalizeJSONNumberForYAML(nested) }
    return item
  default:
    return value
  }
}

`;
  source = source.replace(oldFunc, helper + marker + '\n' + oldFunc.replace('yamlPath := c.genOutputPath(suffixYAML)', 'for _, step := range c.tCase.Steps {\n\t\tif step == nil { continue }\n\t\tfor index, validator := range step.Validators {\n\t\t\tstep.Validators[index] = normalizeJSONNumberForYAML(validator)\n\t\t}\n\t}\n\tyamlPath := c.genOutputPath(suffixYAML)'));
  await writeFile(sourcePath, source, "utf8");
  return { jsonNumberYAMLPatched: true };
}

export async function applyHttpRunnerBoomerCommandPatch(sourceRoot) {
  const root = path.resolve(sourceRoot);
  const moduleFile = await readFile(path.join(root, "go.mod"), "utf8");
  if (!moduleFile.split(/\r?\n/).some(line => line.trim() === EXPECTED_MODULE)) {
    throw new Error("Refusing to add Boomer to an unexpected HttpRunner source tree.");
  }
  const commandPath = path.join(root, "cmd", "boom.go");
  const templatePath = path.join(path.dirname(fileURLToPath(import.meta.url)), "patches", "boom.go");
  const template = await readFile(templatePath, "utf8");
  const commandMarker = "// HttpRunner Harness: embedded Boomer command.";
  let commandSource = "";
  try { commandSource = await readFile(commandPath, "utf8"); } catch (error) { if (error.code !== "ENOENT") throw error; }
  if (commandSource && !commandSource.includes(commandMarker)) {
    throw new Error("Pinned HttpRunner cmd/boom.go already exists without the Harness marker; refusing to overwrite it.");
  }
  if (!commandSource.includes(commandMarker)) {
    await writeFile(commandPath, commandMarker + "\n" + template, "utf8");
  }

  const mainPath = path.join(root, "cmd", "cli", "main.go");
  let mainSource = (await readFile(mainPath, "utf8")).replace(/\r\n/g, "\n");
  const registration = "cmd.RootCmd.AddCommand(cmd.CmdBoom)";
  if (!mainSource.includes(registration)) {
    const runRegistration = mainSource.match(/^([ \\t]*)cmd\\.RootCmd\\.AddCommand\\(cmd\\.CmdRun\\)[ \\t]*$/m);
    if (!runRegistration) throw new Error("Pinned HttpRunner CLI command registration changed; cannot register Boomer safely.");
    mainSource = mainSource.replace(runRegistration[0], runRegistration[0] + "\\n" + runRegistration[1] + registration);
    await writeFile(mainPath, mainSource, "utf8");
  }

  if (!moduleFile.includes("github.com/myzhan/boomer")) {
    execFileSync("go", ["get", "github.com/myzhan/boomer@ffeaf658310046c903bfd4bb3129eaab9c9e41d4"], {
      cwd: root, stdio: "inherit"
    });
  }
  return { boomerCommandPatched: true };
}

export async function applyUpstreamCompatibilityPatches(sourceRoot) {
  const root = path.resolve(sourceRoot);
  const moduleFile = await readFile(path.join(root, "go.mod"), "utf8");
  if (!moduleFile.split(/\r?\n/).some(line => line.trim() === EXPECTED_MODULE)) {
    throw new Error("Refusing to patch an unexpected HttpRunner source tree.");
  }

  const runnerPath = path.join(root, "runner.go");
  let runner = (await readFile(runnerPath, "utf8")).replace(/\r\n/g, "\n");
  const uninitializedTestingT = "\tif t == nil {\n\t\tt = &testing.T{}\n\t}\n";
  const runnerMarker = "// CLI mode keeps a nil testing reporter";
  if (runner.includes(uninitializedTestingT)) {
    runner = runner.replace(uninitializedTestingT, "\t" + runnerMarker + "; assertion errors are returned by the runner.\n");
    await writeFile(runnerPath, runner, "utf8");
  } else if (!runner.includes(runnerMarker)) {
    throw new Error("Pinned HttpRunner NewRunner implementation changed; refusing an unreviewed patch.");
  }

  // YAML v2 decodes nested mappings as map[interface{}]interface{}.
  // encoding/json cannot marshal those maps; normalize the loaded testcase tree
  // before HttpRunner persists its JSON testcase copy.
  const yamlMapMarker = "// HttpRunner Harness: normalize YAML map keys before JSON testcase persistence.";
  if (!runner.includes(yamlMapMarker)) {
    const saveAnchor = "\terr = testCase.Dump2JSON(jsonCasePath)";
    if (!runner.includes(saveAnchor)) {
      throw new Error("Pinned HttpRunner saveJSONCase persistence call changed; refusing an unreviewed YAML map normalization patch.");
    }
    const yamlMapHelper = `func normalizeYAMLMapKeys(value reflect.Value) reflect.Value {
  if !value.IsValid() { return value }
  switch value.Kind() {
  case reflect.Interface:
    if value.IsNil() { return value }
    normalized := normalizeYAMLMapKeys(value.Elem())
    result := reflect.New(value.Type()).Elem()
    result.Set(normalized)
    return result
  case reflect.Ptr:
    if value.IsNil() { return value }
    result := reflect.New(value.Type().Elem())
    result.Elem().Set(normalizeYAMLMapKeys(value.Elem()))
    return result
  case reflect.Struct:
    result := reflect.New(value.Type()).Elem()
    result.Set(value)
    for index := 0; index < value.NumField(); index++ {
      if result.Field(index).CanSet() && value.Type().Field(index).IsExported() {
        result.Field(index).Set(normalizeYAMLMapKeys(value.Field(index)))
      }
    }
    return result
  case reflect.Map:
    if value.IsNil() { return value }
    if value.Type().Key().Kind() != reflect.String {
      result := reflect.MakeMap(reflect.TypeOf(map[string]interface{}{}))
      iter := value.MapRange()
      for iter.Next() {
        key := fmt.Sprint(iter.Key().Interface())
        nested := normalizeYAMLMapKeys(iter.Value())
        result.SetMapIndex(reflect.ValueOf(key), nested)
      }
      return result
    }
    result := reflect.MakeMapWithSize(value.Type(), value.Len())
    iter := value.MapRange()
    for iter.Next() {
      result.SetMapIndex(iter.Key(), normalizeYAMLMapKeys(iter.Value()))
    }
    return result
  case reflect.Slice:
    if value.IsNil() { return value }
    result := reflect.MakeSlice(value.Type(), value.Len(), value.Len())
    for index := 0; index < value.Len(); index++ {
      result.Index(index).Set(normalizeYAMLMapKeys(value.Index(index)))
    }
    return result
  case reflect.Array:
    result := reflect.New(value.Type()).Elem()
    for index := 0; index < value.Len(); index++ {
      result.Index(index).Set(normalizeYAMLMapKeys(value.Index(index)))
    }
    return result
  default:
    return value
  }
}

`;
    const saveMarker = yamlMapMarker + "\n\treflect.ValueOf(testCase).Elem().Set(normalizeYAMLMapKeys(reflect.ValueOf(testCase).Elem()))\n";
    runner = runner.replace("// saveJSONCase saves the original JSON case content to the results directory", yamlMapHelper + "// saveJSONCase saves the original JSON case content to the results directory");
    runner = runner.replace(saveAnchor, saveMarker + saveAnchor);
  }

  // Each testcase-level parameter iteration must start from pristine step
  // definitions. ParseStep mutates request fields while resolving variables;
  // reusing those objects leaks the first iteration's values into later runs.
  const iterationMarker = "// HttpRunner Harness: isolate mutable testcase steps for each parameter iteration.";
  const iterationLoop = "\t\tfor it := caseRunner.parametersIterator; it.HasNext(); {";
  if (!runner.includes(iterationMarker)) {
    if (!runner.includes(iterationLoop)) {
      throw new Error("Pinned HttpRunner testcase parameter loop changed; refusing an unreviewed isolation patch.");
    }
    runner = runner.replace(iterationLoop,
      "\t\t" + iterationMarker + "\n" +
      "\t\toriginalTestSteps := caseRunner.TestSteps\n" +
      iterationLoop + "\n" +
      "\t\t\titerationTestSteps := make([]IStep, 0, len(originalTestSteps))\n" +
      "\t\t\tfor _, originalStep := range originalTestSteps {\n" +
      "\t\t\t\tstepValue := reflect.ValueOf(originalStep)\n" +
      "\t\t\t\tif !stepValue.IsValid() || stepValue.Kind() != reflect.Ptr || stepValue.IsNil() {\n" +
      "\t\t\t\t\treturn errors.New(\"invalid testcase step while isolating parameter iteration\")\n" +
      "\t\t\t\t}\n" +
      "\t\t\t\tclonedStep := reflect.New(stepValue.Elem().Type())\n" +
      "\t\t\t\tif err := copier.CopyWithOption(clonedStep.Interface(), originalStep, copier.Option{DeepCopy: true}); err != nil {\n" +
      "\t\t\t\t\treturn errors.Wrap(err, \"copy testcase step for parameter iteration failed\")\n" +
      "\t\t\t\t}\n" +
      "\t\t\t\titerationTestSteps = append(iterationTestSteps, clonedStep.Interface().(IStep))\n" +
      "\t\t\t}\n" +
      "\t\t\tcaseRunner.TestSteps = iterationTestSteps");
    await writeFile(runnerPath, runner, "utf8");
  }

  if (runner.includes(iterationMarker) && !/^[ \t]*"reflect"$/m.test(runner)) {
    const importBlock = runner.match(/import \([\s\S]*?\n\)/);
    if (importBlock) {
      runner = runner.replace(importBlock[0], importBlock[0].replace(/\n\)/, '\n\t"reflect"\n)'));
    } else {
      const singleImport = runner.match(/^import "([^"]+)"$/m);
      if (!singleImport) {
        throw new Error("Pinned HttpRunner runner.go import declaration changed; cannot add reflect safely.");
      }
      runner = runner.replace(singleImport[0], 'import (\n\t"' + singleImport[1] + '"\n\t"reflect"\n)');
    }
    await writeFile(runnerPath, runner, "utf8");
  }

  await applyHttpRunnerUniqueParametersPatch(path.join(root, "parameters.go"));
  await applyHttpRunnerMapKeyPatch(path.join(root, "parser.go"));
  await applyHttpRunnerConvertErrorPatch(path.join(root, "cmd", "convert.go"));
  await applyHttpRunnerJSONNumberYAMLPatch(path.join(root, "convert", "to_yaml.go"));
  // YAML v2 also decodes interface-backed mappings inside TestCaseDef fields.
  // Normalize the loaded tree in the converter itself so YAML -> JSON and
  // YAML -> pytest share the same safe representation (not only runner saves).
  const yamlConvertMarker = "// HttpRunner Harness: normalize YAML maps before testcase conversion.";
  const yamlSourcePath = path.join(root, "convert", "from_yaml.go");
  let yamlSource = (await readFile(yamlSourcePath, "utf8")).replace(/\r\n/g, "\n");
  if (!yamlSource.includes(yamlConvertMarker)) {
    const importAnchor = "import (\n\t\"reflect\"";
    if (!yamlSource.includes(importAnchor)) {
      throw new Error("Pinned HttpRunner convert/from_yaml.go imports changed; refusing an unreviewed YAML conversion patch.");
    }
    yamlSource = yamlSource.replace(importAnchor, "import (\n\t\"fmt\"\n\t\"reflect\"");
    const functionAnchor = "func LoadYAMLCase(path string) (*hrp.TestCaseDef, error) {";
    if (!yamlSource.includes(functionAnchor)) {
      throw new Error("Pinned HttpRunner LoadYAMLCase implementation changed; refusing an unreviewed YAML conversion patch.");
    }
    const helper = "// HttpRunner Harness: normalize YAML maps before testcase conversion.\nfunc normalizeYAMLMapKeysForConversion(value reflect.Value) reflect.Value {\n  if !value.IsValid() { return value }\n  switch value.Kind() {\n  case reflect.Interface:\n    if value.IsNil() { return value }\n    normalized := normalizeYAMLMapKeysForConversion(value.Elem())\n    result := reflect.New(value.Type()).Elem()\n    result.Set(normalized)\n    return result\n  case reflect.Ptr:\n    if value.IsNil() { return value }\n    result := reflect.New(value.Type().Elem())\n    result.Elem().Set(normalizeYAMLMapKeysForConversion(value.Elem()))\n    return result\n  case reflect.Struct:\n    result := reflect.New(value.Type()).Elem()\n    result.Set(value)\n    for index := 0; index < value.NumField(); index++ {\n      if result.Field(index).CanSet() && value.Type().Field(index).IsExported() {\n        result.Field(index).Set(normalizeYAMLMapKeysForConversion(value.Field(index)))\n      }\n    }\n    return result\n  case reflect.Map:\n    if value.IsNil() { return value }\n    if value.Type().Key().Kind() != reflect.String {\n      result := reflect.MakeMap(reflect.TypeOf(map[string]interface{}{}))\n      iter := value.MapRange()\n      for iter.Next() {\n        key := fmt.Sprint(iter.Key().Interface())\n        result.SetMapIndex(reflect.ValueOf(key), normalizeYAMLMapKeysForConversion(iter.Value()))\n      }\n      return result\n    }\n    result := reflect.MakeMapWithSize(value.Type(), value.Len())\n    iter := value.MapRange()\n    for iter.Next() {\n      result.SetMapIndex(iter.Key(), normalizeYAMLMapKeysForConversion(iter.Value()))\n    }\n    return result\n  case reflect.Slice:\n    if value.IsNil() { return value }\n    result := reflect.MakeSlice(value.Type(), value.Len(), value.Len())\n    for index := 0; index < value.Len(); index++ {\n      result.Index(index).Set(normalizeYAMLMapKeysForConversion(value.Index(index)))\n    }\n    return result\n  case reflect.Array:\n    result := reflect.New(value.Type()).Elem()\n    for index := 0; index < value.Len(); index++ {\n      result.Index(index).Set(normalizeYAMLMapKeysForConversion(value.Index(index)))\n    }\n    return result\n  default:\n    return value\n  }\n}\n";
    yamlSource = yamlSource.replace(functionAnchor, helper + "\n" + functionAnchor);
    const compatibilityAnchor = "\terr = hrp.ConvertCaseCompatibility(caseJSON)";
    if (!yamlSource.includes(compatibilityAnchor)) {
      throw new Error("Pinned HttpRunner YAML compatibility conversion call changed; refusing an unreviewed YAML conversion patch.");
    }
    yamlSource = yamlSource.replace(
      compatibilityAnchor,
      yamlConvertMarker + "\n\treflect.ValueOf(caseJSON).Elem().Set(normalizeYAMLMapKeysForConversion(reflect.ValueOf(caseJSON).Elem()))\n" + compatibilityAnchor
    );
    await writeFile(yamlSourcePath, yamlSource, "utf8");
  }

  const loggerPath = path.join(root, "logger.go");
  let logger = (await readFile(loggerPath, "utf8")).replace(/\r\n/g, "\n");
  const tzdataMarker = '_ "time/tzdata"';
  if (!logger.includes(tzdataMarker)) {
    const timeImport = logger.match(/(^|\n)([ \t]*)"time"([ \t]*)(\r?\n)/);
    if (!timeImport || !logger.includes("time.LoadLocation(")) {
      throw new Error("Pinned HttpRunner logger timezone initialization changed; refusing an unreviewed patch.");
    }
    const replacement = `${timeImport[1]}${timeImport[2]}"time"${timeImport[3]}${timeImport[4]}${timeImport[2]}_ "time/tzdata"${timeImport[4]}`;
    logger = logger.replace(timeImport[0], replacement);
    await writeFile(loggerPath, logger, "utf8");
  }

  const responsePath = path.join(root, "step_request_response.go");
  let response = (await readFile(responsePath, "utf8")).replace(/\r\n/g, "\n");
  const structMarker = "type validationReporter struct{}";
  if (!response.includes(structMarker)) {
    const responseStruct = "type responseObject struct {";
    if (!response.includes(responseStruct)) throw new Error("Pinned HttpRunner responseObject implementation changed.");
    response = response.replace(responseStruct,
      "type validationReporter struct{}\n\nfunc (validationReporter) Errorf(string, ...interface{}) {}\n\n" + responseStruct);
  }
  const oldAssertion = "result := assertFunc(v.t, checkValue, expectValue)";
  const newAssertion = "var reporter interface{ Errorf(string, ...interface{}) } = validationReporter{}\n" +
    "\t\tif v.t != nil {\n\t\t\treporter = v.t\n\t\t}\n\t\tresult := assertFunc(reporter, checkValue, expectValue)";
  if (response.includes(oldAssertion)) {
    response = response.replace(oldAssertion, newAssertion);
  } else if (!response.includes("result := assertFunc(reporter, checkValue, expectValue)")) {
    throw new Error("Pinned HttpRunner validation assertion implementation changed.");
  }
  if (response.includes("v.t.Fail()")) {
    response = response.replace("v.t.Fail()", "if v.t != nil { v.t.Fail() }");
  }
  const signalCleanupMarker = "// HttpRunner Harness: release signal notifications after each Boomer testcase."; 
  if (!runner.includes(signalCleanupMarker)) {
    runner += "\n" + signalCleanupMarker + "\nfunc (r *HRPRunner) StopSignalNotifications() {\n\tsignal.Stop(r.interruptSignal)\n}\n";
  }
  await writeFile(runnerPath, runner, "utf8");
  await writeFile(responsePath, response, "utf8");
  await applyHttpRunnerBoomerCommandPatch(root);
  return { runnerPatched: true, responsePatched: true, boomerCommandPatched: true };
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const sourceRoot = process.env.HTTPRUNNER_SOURCE_DIR || "upstream/httprunner";
  await applyUpstreamCompatibilityPatches(sourceRoot);
  await patchPinnedFunpluginModule(sourceRoot);
  process.stdout.write("Applied HttpRunner CLI and Python plugin retry compatibility patches.\n");
}
