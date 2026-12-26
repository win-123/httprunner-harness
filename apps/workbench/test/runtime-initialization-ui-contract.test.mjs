import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createWorkflowGuideNavigator, deriveWorkflowGuide, focusWorkflowGuideTarget, resolveWorkflowGuideTarget } from "../web/workflow-guide-navigation.mjs";

const root = new URL("../../../", import.meta.url);
const [html, workbenchModule, server, lifecycle, routes, navigationModule] = await Promise.all([
  readFile(new URL("apps/workbench/web/index.html", root), "utf8"),
  readFile(new URL("apps/workbench/web/workbench.mjs", root), "utf8"),
  readFile(new URL("apps/workbench/src/server.mjs", root), "utf8"),
  readFile(new URL("apps/workbench/src/service-lifecycle.mjs", root), "utf8"),
  readFile(new URL("apps/workbench/src/runtime-http-routes.mjs", root), "utf8"),
  readFile(new URL("apps/workbench/web/workflow-guide-navigation.mjs", root), "utf8"),
]);

const workbench = html + "\n" + workbenchModule;

test("workbench polls controller-backed runtime status and renders initialization errors", () => {
  assert.match(workbench, /fetch\("\/api\/runtime\/status"\)/);
  assert.match(workbench, /function renderRuntime\(state\)/);
  assert.match(workbench, /state\.message/);
  assert.match(workbench, /runtimeRetry/);
  assert.match(server, /handleRuntimeHttpRoute\(req\.method, url\.pathname\)/);
  assert.match(routes, /pathname === "\/api\/runtime\/status"[\s\S]{0,180}controller\.getSnapshot\(\)/);
});

test("runtime recovery UI submits service retry and renders the returned runtime snapshot", () => {
  assert.match(workbench, /fetch\("\/api\/services\/retry",\{method:"POST"\}\)/);
  assert.match(workbench, /renderRuntime\(result\.status\.runtime\|\|result\.status\)/);
  assert.match(routes, /pathname === "\/api\/services\/retry"[\s\S]{0,160}getApplicationServiceLifecycle\(\)\.retry\(\)/);
});

test("runtime retry endpoint preserves accepted and conflict response details", () => {
  assert.match(routes, /pathname === "\/api\/runtime\/retry"[\s\S]{0,240}result\.statusCode/);
  assert.match(routes, /result\.accepted/);
  assert.match(routes, /result\.error/);
});

test("application lifecycle waits for runtime initialization before starting MCP", () => {
  assert.match(lifecycle, /Promise\.resolve\(runtimePromise\)\.then\(async \(\) =>/);
  assert.match(lifecycle, /runtime\.phase !== "ready"/);
  assert.match(lifecycle, /runtimeController\.retry\(\)/);
  assert.match(lifecycle, /return mcpService\.start\(\)/);
});


test("first-run guide follows live workspace, testcase scan, runtime and execution history", () => {
  assert.match(workbench, /guideWorkspacePath=typeof data\.workspace/);
  assert.match(workbench, /guideScanState="scanning"/);
  assert.match(workbench, /guideScanState="ready";guideScanCount=scan\.files\.length/);
  assert.match(workbench, /guideScanState="error";guideScanCount=0/);
  assert.match(workbench, /guideRuntimePhase=data\.hrp\?\.phase/);
  assert.match(workbench, /guideLastRun=\(data\.runs\|\|\[\]\)\.find/);
  assert.match(workbench, /function updateWorkflowGuide\(\)/);
  assert.match(workbench, /执行历史与关联报告/);
});


test("workflow guide scopes run and report completion to the active project", () => {
  assert.match(workbench, /previousWorkspace=guideWorkspacePath/);
  assert.match(workbench, /guideLastRun=null;guideExecutionState="idle"/);
  assert.match(workbench, /isInsideWorkspace\(run\.testcase\?\.path\)/);
  assert.match(workbench, /some\(report=>isInsideWorkspace\(report\.path\)\)/);
  assert.match(workbench, /else \{guideExecutionState="idle";guideExecutionMessage="";\}/);
});

test("workflow guide accepts workspace-relative run and report paths without accepting traversal paths", () => {
  assert.match(workbench, /Run history stores testcase\/report paths relative to the active workspace/);
  assert.match(workbench, /normalized!=="\.\."&&!normalized\.startsWith\("\.\.\/"\)/);
  assert.match(workbench, /normalized\.split\("\/"\)\.includes\("\.\."\)/);
});

test("workflow guide renders a clickable horizontal five-step progress navigator", () => {
  for (const id of ["guideStepProject","guideStepCase","guideStepRuntime","guideStepRun","guideStepReport"]) {
    assert.match(workbench, new RegExp('id="'+id+'"[^>]*role="button"'));
    assert.match(workbench, new RegExp('id="'+id+'"[^>]*tabindex="0"'));
  }
  assert.ok(workbench.includes(".workflow-guide-steps{display:grid;grid-template-columns:repeat(5,minmax(0,1fr))"));
  assert.match(workbench, /按顺序完成下面 5 步/);
  assert.match(workbench, /guideStepTargets/);
  assert.match(workbench, /event\\.key==="Enter"\\|\\|event\\.key===" "/);
  assert.ok(workbench.includes('guideStepReport:{id:"history",tab:"文件与报告"}'));
});


test("each workflow step explains the action and its completion criteria", () => {
  for (const id of ["guideStepProject","guideStepCase","guideStepRuntime","guideStepRun","guideStepReport"]) {
    const start=html.indexOf('id="'+id+'"');
    const end=html.indexOf("</article>",start);
    const card=html.slice(start,end);
    assert.match(card,/guide-detail/);
    assert.match(card,/要做：/);
    assert.match(card,/完成标准：/);
  }
  assert.match(workbench,/testcases\//);
  assert.match(workbench,/选择 YAML \/ JSON 用例/);
  assert.match(workbench,/重试运行时初始化/);
  assert.match(workbench,/开始执行/);
  assert.match(workbench,/执行历史/);
});

test("workflow guide visibly marks the current step and prioritizes blocked steps", () => {
  assert.match(workbench, /function setGuideStep\(id,state,label,isCurrent=false\)/);
  assert.match(workbench, /card\.dataset\.current=isCurrent\?"true":"false"/);
  assert.match(workbench, /step\.id===model\.next\.id/);
  assert.match(workbench, /data-current="true"\]\[data-state="blocked"\]:after/);
  assert.match(workbench, /content:"优先处理"/);
  assert.match(workbench, /content:"当前步骤"/);
  assert.match(workbench, /aria-current","step"/);
});

test("workflow guide exposes the extracted contextual locator without auto-running tests", () => {
  assert.match(workbench, /id="guideFocusNext"/);
  assert.match(workbench, /function locateCurrentGuideStep\(\)/);
  assert.match(workbench, /guideNavigator\.locate\(\)/);
  assert.match(workbench, /guideFocusNext.*addEventListener\("click",locateCurrentGuideStep\)/);
  assert.doesNotMatch(workbench, /guideFocusNext.*addEventListener\("click",\(\)=>\$\("run"\)\.click\(\)/);
  assert.match(navigationModule, /export function resolveWorkflowGuideTarget\(/);
  assert.match(navigationModule, /export function focusWorkflowGuideTarget\(/);
  assert.match(navigationModule, /export function activateWorkflowGuideTab\(/);
});

test("workflow guide keeps runtime recovery focus inside the visible execution tab", () => {
  assert.match(workbench, /runtimePhase:guideRuntimePhase/);
  assert.match(workbench, /guideNavigator\.locate\(\)/);
  assert.match(navigationModule, /export function resolveWorkflowGuideTarget\(/);
  assert.doesNotMatch(workbench, /focusGuideTarget\("runtimeRetry","HttpRunner 服务"\)/);
});

test("workflow guide navigation buttons target the existing workspace tabs", () => {
  assert.match(workbench, /id="guideGoReports"/);
  assert.match(workbench, /id="guideGoProject"/);
  assert.match(workbench, /id="guideGoExecute"/);
  assert.match(workbench, /activateGuideTab\("文件与报告"\)/);
  assert.match(workbench, /activateGuideTab\("项目与 Agent"\)/);
  assert.match(workbench, /activateGuideTab\("测试执行"\)/);
  assert.match(workbench, /guideNavigator\.activate\(label\)/);
});


function makeGuideDocument(elementIds = []) {
  const events = [];
  const elements = new Map(elementIds.map(id => [id, {
    focus: options => events.push(["focus", id, options]),
    scrollIntoView: options => events.push(["scroll", id, options]),
    click: () => events.push(["click", id]),
    textContent: id
  }]));
  const tabs = ["项目与 Agent", "测试执行", "文件与报告"].map(label => ({
    textContent: label,
    click: () => events.push(["tab-click", label]),
    focus: () => events.push(["tab-focus", label])
  }));
  return {
    events,
    getElementById: id => elements.get(id) || null,
    querySelectorAll: selector => selector === ".workspace-tab" ? tabs : []
  };
}

test("workflow guide resolves every live-state branch to the correct control", () => {
  const base = { workspacePath: "/work", scanState: "ready", scanCount: 2, caseSelected: true, runtimePhase: "ready", healthText: "", running: false, hasLastRun: false, executionState: "idle" };
  assert.deepEqual(resolveWorkflowGuideTarget({...base, workspacePath: ""}), {id:"projectOpen",tab:"项目与 Agent"});
  assert.deepEqual(resolveWorkflowGuideTarget({...base, scanState:"scanning"}), {id:"refresh",tab:"测试执行"});
  assert.deepEqual(resolveWorkflowGuideTarget({...base, scanState:"error"}), {id:"refresh",tab:"测试执行"});
  assert.deepEqual(resolveWorkflowGuideTarget({...base, caseSelected:false}), {id:"case",tab:"测试执行"});
  assert.deepEqual(resolveWorkflowGuideTarget({...base, runtimePhase:"error"}), {id:"runtimeRetry",tab:"测试执行"});
  assert.deepEqual(resolveWorkflowGuideTarget({...base, runtimePhase:"initializing"}), {id:"health",tab:"测试执行"});
  assert.deepEqual(resolveWorkflowGuideTarget({...base, running:true}), {id:"logs",tab:"测试执行"});
  assert.deepEqual(resolveWorkflowGuideTarget({...base, hasLastRun:true}), {id:"history",tab:"文件与报告"});
  assert.deepEqual(resolveWorkflowGuideTarget(base), {id:"run",tab:"测试执行"});
});

test("workflow guide derives five live stages, blockers, and report outcomes", () => {
  const base={workspacePath:"/project",scanState:"ready",scanCount:2,caseSelected:true,runtimePhase:"ready",reportEnabled:true};
  let model=deriveWorkflowGuide({...base,caseSelected:false});assert.equal(model.steps.length,5);assert.equal(model.next.id,"guideStepCase");
  model=deriveWorkflowGuide({...base,runtimePhase:"error"});assert.equal(model.next.id,"guideStepRuntime");assert.equal(model.steps[2].state,"blocked");
  model=deriveWorkflowGuide({...base,running:true});assert.equal(model.next.id,"guideStepRun");assert.equal(model.steps[3].state,"active");
  model=deriveWorkflowGuide({...base,hasLastRun:true,lastRunStatus:"success",reportCount:1});assert.equal(model.complete,true);assert.equal(model.steps[4].state,"done");
  model=deriveWorkflowGuide({...base,hasLastRun:true,lastRunStatus:"failed",reportCount:0});assert.equal(model.next.id,"guideStepRun");assert.equal(model.steps[3].state,"blocked");assert.equal(model.steps[4].state,"blocked");
  model=deriveWorkflowGuide({...base,hasLastRun:true,lastRunStatus:"success",reportCount:0,reportEnabled:false});assert.equal(model.steps[4].state,"active");
});


test("workflow guide labels all five stages with matching step numbers", () => {
  assert.match(workbench, /aria-label="第 4 步：执行测试/);
  assert.match(workbench, /<strong>执行测试<\/strong>/);
  assert.match(workbench, /aria-label="第 5 步：查看结果/);
});

test("failed run step points users to logs instead of restarting immediately", () => {
  assert.match(workbench, /guideStepRun:\(\)=>\(\{id:activeRunIdForGuide\(\)\|\|\["failed","failure","error","cancelled","cancel","interrupted","timeout"\]/);
});

test("workflow guide navigation performs real tab click, focus and target scrolling", () => {
  const doc = makeGuideDocument(["run"]);
  const navigator = createWorkflowGuideNavigator({document:doc,getElement:id=>doc.getElementById(id),getState:()=>({workspacePath:"/work",scanState:"ready",scanCount:1,caseSelected:true,runtimePhase:"ready"})});
  assert.equal(navigator.locate(), true);
  assert.deepEqual(doc.events.map(event=>event.slice(0,2)), [
    ["tab-click","测试执行"], ["tab-focus","测试执行"], ["focus","run"], ["scroll","run"]
  ]);
});

test("workflow guide refuses hidden targets and makes non-native targets programmatically focusable", () => {
  const events=[];
  const hiddenTarget={hidden:false,disabled:false,tabIndex:-1,closest:selector=>selector==="[hidden]"?{}:null,focus:()=>events.push("focus"),scrollIntoView:()=>events.push("scroll")};
  const visibleTarget={hidden:false,disabled:false,tabIndex:-1,closest:()=>null,focus:()=>events.push("focus"),scrollIntoView:()=>events.push("scroll")};
  const doc={querySelectorAll:()=>[]};
  assert.equal(focusWorkflowGuideTarget(doc,()=>hiddenTarget,"target"),false);
  assert.deepEqual(events,[]);
  assert.equal(focusWorkflowGuideTarget(doc,()=>visibleTarget,"target"),true);
  assert.equal(visibleTarget.tabIndex,-1);
  assert.deepEqual(events,["focus","scroll"]);
});

test("workflow guide refuses disabled or non-focusable targets", () => {
  const doc={querySelectorAll:()=>[]};
  const disabled={disabled:true,focus(){throw new Error("must not focus")}};
  const nonFocusable={disabled:false,focus:null};
  assert.equal(focusWorkflowGuideTarget(doc,()=>disabled,"target"),false);
  assert.equal(focusWorkflowGuideTarget(doc,()=>nonFocusable,"target"),false);
});

test("workflow guide navigation does not report success when the target control is missing", () => {
  const doc = makeGuideDocument([]);
  const navigator = createWorkflowGuideNavigator({document:doc,getElement:id=>doc.getElementById(id),getState:()=>({workspacePath:"/work",scanState:"ready",scanCount:1,caseSelected:true,runtimePhase:"ready"})});
  assert.equal(navigator.locate(), false);
  assert.deepEqual(doc.events.slice(0,2).map(event=>event[0]), ["tab-click","tab-focus"]);
});


test("desktop archive verifier requires and imports the packaged workflow guide module", async () => {
  const verifier = await readFile(new URL("scripts/verify-packaged-workspaces.mjs", root), "utf8");
  assert.match(verifier, /apps\/workbench\/web\/workflow-guide-navigation\.mjs/);
  assert.match(verifier, /apps\/workbench\/web\/index\.html/);
  assert.match(verifier, /workbenchHtml\.includes\('src=\"\/workbench\.mjs\"'\)/);
  assert.match(verifier, /workbenchModule\.includes\('\.\/workflow-guide-navigation\.mjs'\)/);
  assert.match(verifier, /await import\(pathToFileURL\(guideModulePath\)\.href\)/);
  assert.match(verifier, /createWorkflowGuideNavigator/);
});


test("testcase scan failures do not overwrite the independent embedded runtime health state", () => {
  const catchStart=workbench.indexOf('guideScanState="error";guideScanCount=0;');
  const catchEnd=workbench.indexOf("\n  }\n}",catchStart);
  assert.ok(catchStart>=0&&catchEnd>catchStart);
  const scanFailure=workbench.slice(catchStart,catchEnd);
  assert.doesNotMatch(scanFailure,/\$\("health"\)\.textContent/);
  const healthyRuntime=deriveWorkflowGuide({workspacePath:"/project",scanState:"error",scanCount:0,caseSelected:false,runtimePhase:"ready",healthText:"hrp 已连接"});
  assert.equal(healthyRuntime.next.id,"guideStepCase");
  assert.notEqual(healthyRuntime.steps[2].state,"blocked");
  const failedRuntime=deriveWorkflowGuide({workspacePath:"/project",scanState:"ready",scanCount:1,caseSelected:true,runtimePhase:"error"});
  assert.equal(failedRuntime.next.id,"guideStepRuntime");
  assert.equal(failedRuntime.steps[2].state,"blocked");
});

test("workflow guide keeps report completion and failed execution recovery distinct", () => {
  const base={workspacePath:"/project",scanState:"ready",scanCount:1,caseSelected:true,runtimePhase:"ready",hasLastRun:true,lastRunStatus:"succeeded"};
  const withReport=deriveWorkflowGuide({...base,reportCount:1});
  assert.equal(withReport.complete,true);
  assert.equal(withReport.steps[4].state,"done");
  const noReport=deriveWorkflowGuide({...base,reportCount:0,reportEnabled:true});
  assert.equal(noReport.complete,false);
  assert.equal(noReport.steps[4].state,"blocked");
  const failed=deriveWorkflowGuide({...base,lastRunStatus:"failed",reportCount:0});
  assert.equal(failed.next.id,"guideStepRun");
  assert.equal(failed.steps[3].state,"blocked");
});
