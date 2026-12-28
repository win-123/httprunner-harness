import { realpath, readFile, stat, mkdir, unlink, rm } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { inspectHarRequests } from "./workspace-files.mjs";
import { createSelectedHarTempFile } from "./har-conversion.mjs";
import { prepareHarMultipartAdapter } from "./har-multipart-adapter.mjs";

const MAX_INPUT_BYTES = 20 * 1024 * 1024;

function isSafeWorkspaceRelativePath(inputPath) {
  return typeof inputPath === "string"
    && inputPath.length > 0
    && inputPath.length <= 1024
    && !inputPath.includes(String.fromCharCode(0))
    && !path.isAbsolute(inputPath)
    && !inputPath.split(/[\\\\/]/).includes("..");
}

async function resolveWorkspaceFile(workspace, workspaceReal, inputPath) {
  const inputReal = await realpath(path.resolve(workspace, inputPath));
  if (!inputReal.startsWith(workspaceReal + path.sep)) {
    throw new Error("输入文件必须位于当前项目目录内。");
  }
  const info = await stat(inputReal);
  if (!info.isFile() || info.size > MAX_INPUT_BYTES) {
    throw new Error("输入必须是小于 20 MiB 的普通文件。");
  }
  return inputReal;
}

export function createHarHttpRouteHandler({ getWorkspace, readJson, json, startCommand }) {
  if (typeof getWorkspace !== "function" || typeof readJson !== "function"
    || typeof json !== "function" || typeof startCommand !== "function") {
    throw new TypeError("HAR route dependencies must be functions.");
  }

  return async function handleHarHttpRoute(req, res, pathname) {
    if (req.method === "POST" && pathname === "/api/har/preview") {
      try {
        const workspace = getWorkspace();
        const body = await readJson(req, 16 * 1024);
        const inputPath = typeof body.inputPath === "string" ? body.inputPath.trim() : "";
        if (!isSafeWorkspaceRelativePath(inputPath)
          || path.extname(inputPath).toLowerCase() !== ".har") {
          return json(res, 400, { error: "请选择工作区内有效的 .har 文件路径。" });
        }
        const workspaceReal = await realpath(workspace);
        const inputReal = await resolveWorkspaceFile(workspace, workspaceReal, inputPath);
        const harBytes = await readFile(inputReal);
        if (harBytes.length > MAX_INPUT_BYTES) {
          return json(res, 400, { error: "HAR 必须是小于 20 MiB 的普通文件。" });
        }
        const inventory = inspectHarRequests(harBytes.toString("utf8"));
        const sourceSha256 = crypto.createHash("sha256").update(harBytes).digest("hex");
        return json(res, 200, { inputPath, sourceSha256, ...inventory });
      } catch (error) {
        return json(res, error.code === "ENOENT" ? 404 : 400, {
          error: error.message, code: "HAR_PREVIEW_INVALID_INPUT",
        });
      }
    }

    if (req.method === "POST" && pathname === "/api/convert") {
      let temporaryInputPath = null;
      let multipartAdapter = null;
      try {
        const workspace = getWorkspace();
        const body = await readJson(req);
        const inputPath = typeof body.inputPath === "string" ? body.inputPath.trim() : "";
        const from = String(body.from || "");
        const to = String(body.to || "");
        const inputExtensions = {
          json: [".json"], yaml: [".yaml", ".yml"], har: [".har"],
          postman: [".json"], curl: [".txt", ".curl"],
        };
        if (!isSafeWorkspaceRelativePath(inputPath)) {
          return json(res, 400, { error: "请选择工作区内的有效相对文件路径。" });
        }
        if (!Object.hasOwn(inputExtensions, from) || !["json", "yaml", "pytest"].includes(to)) {
          return json(res, 400, { error: "不支持的输入或输出格式。" });
        }
        if (to === "pytest" && !["json", "yaml"].includes(from)) {
          return json(res, 400, { error: "Pytest 输出目前只支持 HttpRunner JSON/YAML 用例。" });
        }
        const extension = path.extname(inputPath).toLowerCase();
        if (!inputExtensions[from].includes(extension)) {
          return json(res, 400, { error: "输入文件扩展名与所选输入格式不匹配。" });
        }
        const workspaceReal = await realpath(workspace);
        const inputReal = await resolveWorkspaceFile(workspace, workspaceReal, inputPath);
        const outputRelative = "testcases/converted";
        const outputAbsolute = path.resolve(workspace, outputRelative);
        await mkdir(outputAbsolute, { recursive: true });
        const outputReal = await realpath(outputAbsolute);
        if (!outputReal.startsWith(workspaceReal + path.sep)) {
          return json(res, 400, { error: "输出目录必须位于当前项目目录内。" });
        }

        let conversionInputPath = path.relative(workspaceReal, inputReal).split(path.sep).join("/");
        let selectedCount = null;
        if (from === "har") {
          if (!Array.isArray(body.selectedIndices) || body.selectedIndices.length === 0) {
            return json(res, 400, {
              error: "HAR 转换前必须先预览并明确选择请求。",
              code: "HAR_SELECTION_REQUIRED",
            });
          }
          const harBytes = await readFile(inputReal);
          const prepared = await createSelectedHarTempFile({
            workspaceDir: workspace,
            sourceBytes: harBytes,
            expectedSha256: body.sourceSha256,
            selectedIndices: body.selectedIndices,
          });
          temporaryInputPath = prepared.path;
          selectedCount = prepared.selectedCount;
          conversionInputPath = path.basename(temporaryInputPath);
          if (to === "yaml" || to === "json") {
            const selectedArchive = JSON.parse(await readFile(temporaryInputPath, "utf8"));
            const outputPath = path.join(outputAbsolute, path.basename(conversionInputPath).replace(/\\.har$/i, "_test." + to));
            multipartAdapter = await prepareHarMultipartAdapter({
              workspaceDir: workspace, harArchive: selectedArchive, outputPath, outputFormat: to,
            });
          }
        }

        const args = [
          "--from-" + from, "--to-" + to,
          "--output-dir", outputRelative, conversionInputPath,
        ];
        const run = startCommand({
          command: "convert",
          args,
          ...(temporaryInputPath ? { cleanupPaths: [temporaryInputPath] } : {}),
          ...(multipartAdapter?.cleanupDirectory ? { cleanupDirectories: [multipartAdapter.cleanupDirectory] } : {}),
          ...(multipartAdapter ? { afterExecute: async result => {
            if (result.status === "succeeded") await multipartAdapter.apply();
          } } : {}),
        });
        temporaryInputPath = null;
        return json(res, 202, {
          id: run.id, command: "convert", status: run.status, inputPath,
          ...(selectedCount !== null ? { selectedCount } : {}),
          outputDirectory: outputRelative, outputFormat: to,
        });
      } catch (error) {
        if (multipartAdapter?.cleanupDirectory) {
          try { await rm(multipartAdapter.cleanupDirectory, { recursive: true, force: true }); }
          catch (cleanupError) { error.cleanupError = cleanupError.message; }
        }
        if (temporaryInputPath) {
          try { await unlink(temporaryInputPath); }
          catch (cleanupError) {
            if (cleanupError.code !== "ENOENT") error.cleanupError = cleanupError.message;
          }
        }
        const status = Number.isInteger(error.statusCode) ? error.statusCode
          : error.code === "ENOENT" ? 404
            : error.code === "HAR_SOURCE_CHANGED" ? 409 : 400;
        return json(res, status, {
          error: error.message,
          ...(error.cleanupError ? { cleanupError: error.cleanupError } : {}),
          code: error.code || "HRP_CONVERT_INVALID_INPUT",
        });
      }
    }
    return false;
  };
}
