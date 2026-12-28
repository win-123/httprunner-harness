import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test("HAR preview response is discarded if the input path or format changed while awaiting it", async () => {
  const source = await readFile(path.join(root, "apps/workbench/web/workbench.mjs"), "utf8");
  const responseStart = source.indexOf('const result=await response.json();if(!response.ok)throw new Error(result.error||"HAR 解析失败");');
  assert.notEqual(responseStart, -1);

  const guardStart = source.indexOf('if(document.getElementById("convertInput").value.trim()!==inputPath||document.getElementById("convertFrom").value!=="har")', responseStart);
  assert.ok(guardStart > responseStart, "freshness guard must run after the preview response and before accepting its inventory");

  const inventoryAccepted = source.indexOf("harInventory=result;harSelected.clear();", guardStart);
  assert.ok(inventoryAccepted > guardStart, "inventory must only be accepted after the freshness guard");
  const rejected = source.slice(guardStart, inventoryAccepted);
  assert.match(rejected, /throw new Error\("HAR 文件路径或输入格式在解析期间发生变化/);
});

test("a rejected HAR preview clears selection and leaves conversion disabled", async () => {
  const source = await readFile(path.join(root, "apps/workbench/web/workbench.mjs"), "utf8");
  const handlerStart = source.indexOf('harPreviewButton.addEventListener("click",async()=>{');
  const handlerEnd = source.indexOf('harPreviewButton.disabled=false', handlerStart);
  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart);
  const handler = source.slice(handlerStart, handlerEnd);
  assert.match(handler, /catch\(error\)\{/);
  assert.match(handler, /harInventory=null;harSelected.clear\(\);harSelection.hidden=true;convertStart.disabled=document.getElementById\("convertFrom"\).value==="har"/);
});
