import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const executable = process.argv[2];
if (!executable) throw new Error("Usage: node scripts/smoke-httprunner.mjs <hrp-binary>");

let requests = 0;
const server = http.createServer((req, res) => {
  if (req.url !== "/health") {
    res.writeHead(404, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: "not found" }));
  }
  requests += 1;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ status: "ok" }));
});

const workspace = await mkdtemp(path.join(os.tmpdir(), "httprunner-smoke-"));
try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const baseURL = `http://127.0.0.1:${address.port}`;
  const yaml = `config:
  name: local API YAML smoke
  base_url: ${baseURL}
teststeps:
  - name: health endpoint
    request:
      method: GET
      url: /health
    validate:
      - check: status_code
        assert: equals
        expect: 200
      - check: body.status
        assert: equals
        expect: ok
`;
  const json = {
    config: { name: "local API JSON smoke", base_url: baseURL },
    teststeps: [{
      name: "health endpoint",
      request: { method: "GET", url: "/health" },
      validate: [
        { check: "status_code", assert: "equals", expect: 200 },
        { check: "body.status", assert: "equals", expect: "ok" }
      ]
    }]
  };
  const cases = [
    ["smoke.yaml", yaml],
    ["smoke.json", JSON.stringify(json, null, 2)]
  ];

  for (const [filename, content] of cases) {
    const testcase = path.join(workspace, filename);
    await writeFile(testcase, content);
    const result = await new Promise((resolve, reject) => {
      const child = spawn(executable, ["run", testcase, "--log-json"], {
        cwd: workspace,
        env: { ...process.env, NO_COLOR: "1" },
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
      });
      let output = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`HttpRunner timed out running ${filename}`));
      }, 30000);
      child.stdout.on("data", chunk => output += chunk.toString());
      child.stderr.on("data", chunk => output += chunk.toString());
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); resolve({ code, output }); });
    });
    if (result.code !== 0) {
      throw new Error(`HttpRunner failed ${filename} (exit ${result.code}):\\n${result.output}`);
    }
    console.log(`PASS ${filename}: ${result.output.slice(-1200)}`);
  }

  if (requests !== 2) throw new Error(`Expected 2 local API requests, received ${requests}`);
  console.log("PASS HttpRunner Go runtime executed both YAML and JSON API testcases against a local HTTP server.");
} finally {
  await new Promise(resolve => server.close(resolve));
  await rm(workspace, { recursive: true, force: true });
}
