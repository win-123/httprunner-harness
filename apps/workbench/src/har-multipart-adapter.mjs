import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import YAML from "yaml";

const TEXTUAL_FILE_TYPES = /^(?:text\/|application\/(?:json|xml|javascript|x-javascript|x-www-form-urlencoded)(?:$|[;+]))/i;

function fail(message, code = "HAR_MULTIPART_UNSUPPORTED") {
  throw Object.assign(new Error(message), { code, statusCode: 422 });
}

function assertSafeUploadToken(value, label) {
  const unsafe = typeof value === "string" && [...value].some(character => {
    const code = character.charCodeAt(0);
    return [";", "=", "\r", "\n", '"', "\\", "/"].includes(character) || code < 32 || code === 127;
  });
  if (typeof value !== "string" || !value || unsafe) {
    fail(`HAR multipart ${label} 缺失或包含 HttpRunner upload 语法无法安全表达的字符。`);
  }
}
function normalizeMimeType(value) {
  const mediaType = typeof value === "string" ? value.split(";")[0].trim() : "";
  if (!/^[A-Za-z0-9!#^_.+-]+\/[A-Za-z0-9!#^_.+-]+$/.test(mediaType)) {
    fail("HAR multipart 文件缺少有效的 contentType，无法安全生成上传字段。");
  }
  const charset = typeof value === "string"
    ? value.split(";").slice(1).map(part => part.trim()).find(part => /^charset=/i.test(part))
    : null;
  if (charset && !/^charset=["']?utf-?8["']?$/i.test(charset)) {
    fail("HAR multipart 文件声明了非 UTF-8 字符集；当前适配器不能保证文件字节无损。");
  }
  return mediaType;
}
function readTestcaseDocument(source, format) {
  try {
    if (format === "json") return JSON.parse(source);
    if (format === "yaml") return YAML.parse(source);
  } catch (error) {
    fail("HttpRunner 原生转换输出无法解析，multipart 适配已中止：" + error.message, "HAR_MULTIPART_OUTPUT_INVALID");
  }
  fail("HAR multipart 适配目前只支持 JSON/YAML testcase 输出。");
}

function writeTestcaseDocument(document, format) {
  return format === "json" ? JSON.stringify(document, null, 2) + "\n" : YAML.stringify(document);
}

function queryPairs(url) {
  return [...url.searchParams.entries()]
    .map(([name, value]) => JSON.stringify([name, value])).sort();
}

function paramsQueryPairs(params) {
  if (params === undefined || params === null) return null;
  if (typeof params !== "object" || Array.isArray(params)) {
    fail("HttpRunner 生成的 query params 结构无效，无法验证 HAR 请求身份。", "HAR_MULTIPART_STEP_MISMATCH");
  }
  const pairs = [];
  for (const [name, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      for (const item of value) pairs.push(JSON.stringify([name, String(item)]));
    } else if (value !== undefined && value !== null) {
      pairs.push(JSON.stringify([name, String(value)]));
    }
  }
  return pairs.sort();
}

function samePairs(left, right) {
  return left.length === right.length && left.every((pair, index) => pair === right[index]);
}

function sameQuery(sourceUrl, generatedUrl, generatedParams) {
  const sourcePairs = queryPairs(sourceUrl);
  const urlPairs = queryPairs(generatedUrl);
  const paramsPairs = paramsQueryPairs(generatedParams);
  // HttpRunner's HAR converter retains the query in request.url and also
  // copies it into request.params. Treat matching copies as one identity,
  // never concatenate them and accidentally count every parameter twice.
  if (paramsPairs !== null && urlPairs.length && !samePairs(urlPairs, paramsPairs)) return false;
  const generatedPairs = paramsPairs !== null ? paramsPairs : urlPairs;
  return samePairs(sourcePairs, generatedPairs);
}

/**
 * Prepare a post-conversion compatibility adapter for selected HAR multipart entries.
 * File bytes are accepted only as non-empty UTF-8 text from HAR postData.params[].value.
 * The returned asset directory must be registered in the run cleanup lifecycle.
 */
export async function prepareHarMultipartAdapter({ workspaceDir, harArchive, outputPath, outputFormat }) {
  const entries = harArchive?.log?.entries;
  if (!Array.isArray(entries)) throw new TypeError("A selected HAR archive is required.");
  const multipartEntries = entries.filter(entry =>
    /^multipart\/form-data(?:\s*;|$)/i.test(entry?.request?.postData?.mimeType || ""),
  );
  if (!multipartEntries.length) return { cleanupDirectory: null, apply: async () => ({ adaptedRequests: 0, files: 0 }) };

  const assetDirectory = await mkdtemp(path.join(workspaceDir, ".httprunner-har-assets-"));
  let fileCount = 0;
  const mappings = new Map();
  try {
    for (const entry of multipartEntries) {
      const request = entry.request;
      const params = request.postData?.params;
      if (!Array.isArray(params) || !params.length) {
        fail("HAR multipart 请求缺少 postData.params；请重新导出 HAR 或手动补充请求表单。");
      }
      const upload = Object.create(null);
      for (const param of params) {
        if (!param || typeof param.name !== "string" || !param.name) {
          fail("HAR multipart 表单字段缺少有效名称，无法安全转换。");
        }
        assertSafeUploadToken(param.name, "field name");
        if (Object.hasOwn(upload, param.name)) {
          fail(`HAR multipart 包含重复字段“${param.name}”，HttpRunner upload 映射无法无损表达；已停止转换以避免丢数据。`);
        }
        if (Object.hasOwn(param, "fileName")) {
          assertSafeUploadToken(param.fileName, "filename");
          const mimeType = normalizeMimeType(param.contentType);
          if (!TEXTUAL_FILE_TYPES.test(mimeType)) {
            fail(`文件“${param.fileName}”的类型 ${mimeType} 不能从 HAR 文本 value 证明为无损内容；请在转换后重新选择原始文件。`);
          }
          if (typeof param.value !== "string" || param.value.length === 0) {
            fail(`HAR 未包含文件“${param.fileName}”的可恢复内容；请重新选择原始文件后再转换。`);
          }
          const fileBytes = Buffer.from(param.value, "utf8");
          if (fileBytes.toString("utf8") !== param.value) {
            fail(`文件“${param.fileName}”包含无效 UTF-8 字符序列，无法保证 HAR 文件内容无损。`);
          }
          const assetName = crypto.randomUUID() + ".upload";
          const assetPath = path.join(assetDirectory, assetName);
          await writeFile(assetPath, fileBytes, { flag: "wx", mode: 0o600 });
          const relativePath = path.relative(workspaceDir, assetPath).split(path.sep).join("/");
          upload[param.name] = `@"${relativePath}";type=${mimeType};filename=${param.fileName}`;
          fileCount += 1;
        } else {
          if (typeof param.value !== "string") {
            fail(`HAR multipart 文本字段“${param.name}”缺少字符串 value。`);
          }
          if (/[;=]/.test(param.value) || param.value.startsWith("@")
            || param.value.startsWith('"') || param.value.endsWith('"')) {
            fail(`HAR multipart 文本字段“${param.name}”包含 HttpRunner upload 表达式的保留语法字符，无法无损传递。`);
          }
          upload[param.name] = param.value;
        }
      }
      mappings.set(entry, upload);
    }
  } catch (error) {
    await rm(assetDirectory, { recursive: true, force: true });
    throw error;
  }

  return {
    cleanupDirectory: assetDirectory,
    async apply() {
      const source = await readFile(outputPath, "utf8");
      const document = readTestcaseDocument(source, outputFormat);
      if (!document || !Array.isArray(document.teststeps) || document.teststeps.length !== entries.length) {
        fail("HAR 选中请求数与 HttpRunner 生成的 testcase step 数不一致，拒绝猜测 multipart 对应关系。", "HAR_MULTIPART_STEP_MISMATCH");
      }
      let adaptedRequests = 0;
      for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index];
        const upload = mappings.get(entry);
        if (!upload) continue;
        const step = document.teststeps[index];
        const request = step?.request;
        if (!request || typeof request !== "object" || Array.isArray(request)) {
          fail(`第 ${index + 1} 个 HAR 请求未能匹配到 HttpRunner request step。`, "HAR_MULTIPART_STEP_MISMATCH");
        }
        const sourceUrl = new URL(entry.request.url);
        const generatedUrl = new URL(String(request.url || ""));
        if (String(request.method || "").toUpperCase() !== String(entry.request.method || "").toUpperCase()
          || generatedUrl.origin !== sourceUrl.origin || generatedUrl.pathname !== sourceUrl.pathname
          || !sameQuery(sourceUrl, generatedUrl, request.params)) {
          fail(`第 ${index + 1} 个 HAR 请求与生成的 HttpRunner step 身份不匹配，拒绝错误注入上传数据。`, "HAR_MULTIPART_STEP_MISMATCH");
        }
        request.upload = upload;
        if (request.headers && typeof request.headers === "object" && !Array.isArray(request.headers)) {
          for (const key of Object.keys(request.headers)) {
            if (/^(?:content-type|content-length)$/i.test(key)) delete request.headers[key];
          }
        }
        adaptedRequests += 1;
      }
      await writeFile(outputPath, writeTestcaseDocument(document, outputFormat), { mode: 0o600 });
      return { adaptedRequests, files: fileCount };
    },
  };
}
