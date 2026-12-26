const FAILED_RUN_STATES = new Set(["failed", "failure", "error", "cancelled", "cancel", "interrupted", "timeout"]);

export function deriveWorkflowGuide(state = {}) {
  const hasProject=!!state.workspacePath, hasCases=state.scanState==="ready"&&state.scanCount>0, hasCase=!!state.caseSelected;
  const runtimeReady=state.runtimePhase==="ready"||/hrp 已连接/.test(state.healthText||"");
  const runtimeBlocked=state.runtimePhase==="error"||/检查失败|运行环境异常/.test(state.healthText||"");
  const running=!!state.running||state.executionState==="running", completed=!!state.hasLastRun||state.executionState==="done";
  const failed=FAILED_RUN_STATES.has(String(state.lastRunStatus||"").toLowerCase()), hasReport=Number(state.reportCount||0)>0, reportEnabled=state.reportEnabled!==false;
  const steps=[
    {id:"guideStepProject",title:"准备项目",target:{id:"projectOpen",tab:"项目与 Agent"},state:hasProject?"done":"active",status:hasProject?"项目已打开":"等待打开或新建项目",detail:"打开已有 HttpRunner 项目，或创建新项目目录。"},
    {id:"guideStepCase",title:"准备用例",target:{id:state.scanState==="error"||state.scanState==="scanning"||state.scanCount===0?"refresh":"case",tab:"测试执行"},state:!hasProject?"todo":state.scanState==="error"||(state.scanState==="ready"&&!hasCases)?"blocked":!hasCases?"active":hasCase?"done":"active",status:!hasProject?"等待项目":state.scanState==="scanning"?"正在扫描用例…":state.scanState==="error"?"用例扫描失败":!hasCases?"未发现 YAML / JSON 用例":hasCase?"已选择用例":"发现 "+state.scanCount+" 个用例，待选择",detail:"扫描 testcases/，选择 YAML 或 JSON 用例；也可使用用例编辑器。"},
    {id:"guideStepRuntime",title:"检查运行环境",target:{id:runtimeBlocked?"runtimeRetry":"health",tab:"测试执行"},state:!hasProject||!hasCase?"todo":runtimeBlocked?"blocked":runtimeReady?"done":"active",status:!hasProject||!hasCase?"等待用例准备":runtimeBlocked?"运行环境异常，可重试初始化":runtimeReady?"内置 HttpRunner 已就绪":"正在准备内置 HttpRunner",detail:"由应用内置运行时提供 hrp，无需单独安装命令行工具。"},
    {id:"guideStepRun",title:"执行测试",target:{id:running||failed?"logs":"run",tab:"测试执行"},state:running?"active":failed?"blocked":completed?"done":hasProject&&hasCase&&runtimeReady?"active":"todo",status:running?"测试执行中，请查看实时日志":failed?"执行失败或中断，请先查看日志":completed?"执行已完成":"等待开始执行",detail:"确认执行选项后启动测试；运行中可查看日志或停止任务。"},
    {id:"guideStepReport",title:"查看结果",target:{id:"history",tab:"文件与报告"},state:!completed?"todo":hasReport?"done":reportEnabled?"blocked":"active",status:!completed?"等待执行完成":hasReport?"已生成报告":reportEnabled?"未检测到报告，需检查执行记录":"本次未启用 HTML 报告",detail:"在执行历史中核对结果；需要 HTML 报告时启用报告选项后重新执行。"}
  ];
  let nextIndex=steps.findIndex(step=>step.state==="blocked"||step.state==="active");if(nextIndex<0)nextIndex=steps.findIndex(step=>step.state==="todo");
  const next=steps[nextIndex]||steps[steps.length-1];
  const overall=!hasProject?"第 1 / 5 步":state.scanState==="error"?"用例扫描异常":state.scanState==="scanning"?"正在扫描用例":runtimeBlocked&&hasCase?"运行环境异常":running?"测试执行中":completed&&hasReport&&!failed?"流程已完成":"第 "+(nextIndex+1)+" / 5 步";
  let message="下一步："+next.title+"。";
  if(next.id==="guideStepProject")message="下一步：打开已有项目，或新建一个 HttpRunner 项目。";
  else if(next.id==="guideStepCase")message=state.scanState==="scanning"?"正在扫描当前项目的 testcases/ 目录，请稍候；如果长时间无响应，可点击“刷新项目”重试。":state.scanState==="error"?"当前阻塞：用例目录扫描失败。请检查项目目录权限和扫描错误，再点击“刷新项目”。":!hasCases?"当前项目尚未发现 YAML / JSON 用例。请将用例放入 testcases/，再刷新项目。":"已发现 "+state.scanCount+" 个用例。下一步：选择一个要执行的用例。";
  else if(next.id==="guideStepRuntime")message=runtimeBlocked?"当前阻塞：内置 HttpRunner 运行时初始化失败。查看运行环境错误并点击“重试运行时初始化”；无需安装本机 hrp。":"项目和用例已准备好，正在等待应用内置 HttpRunner 运行时就绪。";
  else if(next.id==="guideStepRun")message=running?"测试正在执行，请查看实时日志；结束后系统会自动更新执行历史。":failed?"本次执行失败或中断。先查看实时日志和错误详情，修复用例或环境问题后再重新执行。":"运行环境已就绪。确认报告、摘要等选项后，点击“开始执行”。";
  else if(next.id==="guideStepReport")message=hasReport?"执行结果与报告已关联。打开文件与报告页签查看本次报告。":reportEnabled?"执行已结束但未检测到关联报告。请先核对执行记录；如报告缺失，检查日志并重新生成。":"本次未启用 HTML 报告。可查看执行历史；如需网页报告，请勾选“生成 HTML 报告”后重新执行。";
  return {steps,next,nextIndex,overall,message,complete:completed&&hasReport&&!failed};
}
export function resolveWorkflowGuideTarget(state={}){return deriveWorkflowGuide(state).next.target;}
export function activateWorkflowGuideTab(document,label){const button=[...document.querySelectorAll(".workspace-tab")].find(item=>item.textContent.trim()===label);if(!button)return false;button.click();button.focus();return true;}
export function focusWorkflowGuideTarget(document,getElement,id,tab){if(tab&&!activateWorkflowGuideTab(document,tab))return false;const target=getElement(id);if(!target||target.disabled||target.hidden||target.closest?.("[hidden]")||typeof target.focus!=="function")return false;if(typeof target.tabIndex==="number"&&target.tabIndex<0)target.tabIndex=-1;target.focus({preventScroll:false});target.scrollIntoView?.({behavior:"smooth",block:"center"});return true;}
export function createWorkflowGuideNavigator({document,getElement,getState}){return{activate:label=>activateWorkflowGuideTab(document,label),focus:(id,tab)=>focusWorkflowGuideTarget(document,getElement,id,tab),locate:()=>{const target=resolveWorkflowGuideTarget(getState());return focusWorkflowGuideTarget(document,getElement,target.id,target.tab);}};}
