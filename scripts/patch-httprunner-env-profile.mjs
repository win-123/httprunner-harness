import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const source = process.argv[2];
if (!source) throw new Error("Usage: node scripts/patch-httprunner-env-profile.mjs <upstream-httprunner-dir>");
const file = path.join(source, "testcase.go");
let content = await readFile(file, "utf8");
if (!content.includes('"path/filepath"')) throw new Error("HttpRunner testcase.go import layout changed: filepath import not found");
if (!content.includes('"os"')) content = content.replace('"fmt"\n\t"path/filepath"', '"fmt"\n\t"os"\n\t"path/filepath"');
const original = '\tdotEnvPath := filepath.Join(projectRootDir, ".env")';
const replacement = [
  '\tenvFile := os.Getenv("HRP_ENV_FILE")',
  '\tif envFile == "" {',
  '\t\tenvFile = ".env"',
  '\t}',
  '\tif filepath.Base(envFile) != envFile || (envFile != ".env" && !strings.HasPrefix(envFile, ".env.")) {',
  '\t\treturn nil, errors.New("invalid HRP_ENV_FILE: expected .env or a project-local .env.<profile> file")',
  '\t}',
  '\tdotEnvPath := filepath.Join(projectRootDir, envFile)',
  '\t// Workbench may discover a plugin root outside the selected workspace; fall back to hrp working directory.',
  '\tif !builtin.IsFilePathExists(dotEnvPath) {',
  '\t\tworkingDir, err := os.Getwd()',
  '\t\tif err != nil {',
  '\t\t\treturn nil, errors.Wrap(err, "get working directory for environment profile")',
  '\t\t}',
  '\t\tworkingDirEnvPath := filepath.Join(workingDir, envFile)',
  '\t\tif builtin.IsFilePathExists(workingDirEnvPath) {',
  '\t\t\tdotEnvPath = workingDirEnvPath',
  '\t\t}',
  '\t}'
].join("\n");
if (content.includes(original)) {
  content = content.replace(original, replacement);
} else if (!content.includes('os.Getenv("HRP_ENV_FILE")')) {
  throw new Error("HttpRunner testcase.go layout changed: cannot locate .env loading statement");
}
if (!content.includes('"strings"')) content = content.replace('"os"\n\t"path/filepath"', '"os"\n\t"path/filepath"\n\t"strings"');
await writeFile(file, content);
console.log("Applied HttpRunner project-local environment profile patch");
