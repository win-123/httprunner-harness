const { contextBridge, ipcRenderer } = require("electron");

// Expose only narrow Agent operations; no Node.js, filesystem, shell, or generic IPC.
contextBridge.exposeInMainWorld("httprunnerAgent", Object.freeze({
  getStatus: () => ipcRenderer.invoke("httprunner-agent:status"),
  prompt: (input, sessionId) => ipcRenderer.invoke("httprunner-agent:prompt", {
    input,
    ...(sessionId === undefined ? {} : { sessionId }),
  }),
  getConfig: () => ipcRenderer.invoke("httprunner-agent:config:get"),
  saveConfig: config => ipcRenderer.invoke("httprunner-agent:config:save", config),
  clearConfig: () => ipcRenderer.invoke("httprunner-agent:config:clear"),
}));
