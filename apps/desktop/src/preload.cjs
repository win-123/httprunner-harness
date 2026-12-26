const { contextBridge, ipcRenderer } = require("electron");
const { normalizeBrowserAddress } = require("./browser-navigation.cjs");

// Expose only narrow Agent operations; no Node.js, filesystem, shell, or generic IPC.
contextBridge.exposeInMainWorld("httprunnerBrowser", Object.freeze({
  normalizeAddress: value => normalizeBrowserAddress(value),
}));

contextBridge.exposeInMainWorld("httprunnerAgent", Object.freeze({
  getStatus: () => ipcRenderer.invoke("httprunner-agent:status"),
  prompt: (input, sessionId) => ipcRenderer.invoke("httprunner-agent:prompt", {
    input,
    ...(sessionId === undefined ? {} : { sessionId }),
  }),
  getConfig: () => ipcRenderer.invoke("httprunner-agent:config:get"),
  saveConfig: config => ipcRenderer.invoke("httprunner-agent:config:save", config),
  clearConfig: () => ipcRenderer.invoke("httprunner-agent:config:clear"),
  respondToApproval: (id, outcome) => ipcRenderer.invoke("httprunner-agent:approval:respond", { id, outcome }),
  onApprovalRequest: callback => {
    if (typeof callback !== "function") throw new TypeError("Approval callback must be a function.");
    const listener = (_event, approval) => callback(approval);
    ipcRenderer.on("httprunner-agent:approval:request", listener);
    return () => ipcRenderer.removeListener("httprunner-agent:approval:request", listener);
  },
}));

contextBridge.exposeInMainWorld("httprunnerProjects", Object.freeze({
  open: () => ipcRenderer.invoke("httprunner-project:open"),
  create: name => ipcRenderer.invoke("httprunner-project:create", name),
  listRecent: () => ipcRenderer.invoke("httprunner-project:recent:list"),
  openRecent: workspace => ipcRenderer.invoke("httprunner-project:recent:open", workspace),
}));
