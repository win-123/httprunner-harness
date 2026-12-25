import path from "node:path";
import { mkdir, rm, writeFile } from "node:fs/promises";

export const STARTER_TESTCASE = `config:
  name: 示例接口测试
  base_url: https://httpbin.org
teststeps:
  - name: 查询接口
    request:
      method: GET
      url: /get
    validate:
      - eq: [status_code, 200]
`;

export async function createProjectTemplate(projectPath) {
  let created = false;
  try {
    await mkdir(projectPath);
    created = true;
    await mkdir(path.join(projectPath, "testcases"));
    await mkdir(path.join(projectPath, "reports"));
    await writeFile(path.join(projectPath, "README.md"),
    "# HttpRunner 项目\\n\\n- `testcases/`：存放 YAML / JSON 测试用例。\\n- `reports/`：存放测试报告。\\n\\n新建项目已附带 `testcases/example.yaml`，请先按实际服务修改其中的 `base_url`。\\n\\n项目运行时使用 HttpRunner Harness 内置运行环境，无需单独安装 hrp。\\n",
      { flag: "wx", mode: 0o600 });
    await writeFile(path.join(projectPath, "testcases", "example.yaml"), STARTER_TESTCASE,
      { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (created) await rm(projectPath, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
