const { contextBridge, ipcRenderer } = require("electron");


// Expose only narrow Agent operations; no Node.js, filesystem, shell, or generic IPC.
contextBridge.exposeInMainWorld("httprunnerBrowser", Object.freeze({
  navigate: address => ipcRenderer.invoke("httprunner-browser:navigate", address),
  openTab: address => ipcRenderer.invoke("httprunner-browser:open-tab", address),
  activateTab: id => ipcRenderer.invoke("httprunner-browser:activate-tab", id),
  closeTab: id => ipcRenderer.invoke("httprunner-browser:close-tab", id),
  back: () => ipcRenderer.invoke("httprunner-browser:back"),
  forward: () => ipcRenderer.invoke("httprunner-browser:forward"),
  reload: () => ipcRenderer.invoke("httprunner-browser:reload"),
  stop: () => ipcRenderer.invoke("httprunner-browser:stop"),
  getState: () => ipcRenderer.invoke("httprunner-browser:state"),
  getPageSummary: () => ipcRenderer.invoke("httprunner-browser:page-summary"),
  setBounds: bounds => ipcRenderer.invoke("httprunner-browser:bounds", bounds),
  onState: callback => {
    if (typeof callback !== "function") throw new TypeError("Browser state callback must be a function.");
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("httprunner-browser:state", listener);
    return () => ipcRenderer.removeListener("httprunner-browser:state", listener);
  },
}));

contextBridge.exposeInMainWorld("httprunnerAgent", Object.freeze({
  getStatus: () => ipcRenderer.invoke("httprunner-agent:status"),
  prompt: (input, sessionId) => ipcRenderer.invoke("httprunner-agent:prompt", {
    input,
    ...(sessionId === undefined ? {} : { sessionId }),
  }),
  removeBundle: target => ipcRenderer.invoke("httprunner-agent:plugin:bundle:remove", { target }),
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
  chooseInputFile: () => ipcRenderer.invoke("httprunner-project:input-file:choose"),
}));
