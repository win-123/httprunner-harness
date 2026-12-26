export function resolveWorkflowGuideTarget(state = {}) {
  const hasProject = !!state.workspacePath;
  const hasCases = state.scanState === "ready" && state.scanCount > 0;
  const runtimeReady = state.runtimePhase === "ready" || /hrp 已连接/.test(state.healthText || "");
  const runtimeBlocked = state.runtimePhase === "error" || /检查失败|运行环境异常/.test(state.healthText || "");
  if (!hasProject) return { id: "projectOpen", tab: "项目与 Agent" };
  if (state.scanState === "error" || state.scanState === "idle" || state.scanState === "scanning" || !hasCases) return { id: "refresh", tab: "测试执行" };
  if (!state.caseSelected) return { id: "case", tab: "测试执行" };
  if (runtimeBlocked) return { id: "runtimeRetry", tab: "测试执行" };
  if (!runtimeReady) return { id: "health", tab: "测试执行" };
  if (state.running || state.executionState === "running") return { id: "logs", tab: "测试执行" };
  if (state.hasLastRun || state.executionState === "done") return { id: "history", tab: "文件与报告" };
  return { id: "run", tab: "测试执行" };
}

export function activateWorkflowGuideTab(document, label) {
  const button = [...document.querySelectorAll(".workspace-tab")].find(item => item.textContent.trim() === label);
  if (!button) return false;
  button.click();
  button.focus();
  return true;
}

export function focusWorkflowGuideTarget(document, getElement, id, tab) {
  if (tab) activateWorkflowGuideTab(document, tab);
  const target = getElement(id);
  if (!target) return false;
  target.focus({ preventScroll: false });
  target.scrollIntoView?.({ behavior: "smooth", block: "center" });
  return true;
}

export function createWorkflowGuideNavigator({ document, getElement, getState }) {
  return {
    activate: label => activateWorkflowGuideTab(document, label),
    focus: (id, tab) => focusWorkflowGuideTarget(document, getElement, id, tab),
    locate: () => {
      const target = resolveWorkflowGuideTarget(getState());
      return focusWorkflowGuideTarget(document, getElement, target.id, target.tab);
    }
  };
}
