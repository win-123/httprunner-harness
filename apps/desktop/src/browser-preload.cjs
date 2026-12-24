const { contextBridge } = require("electron");
const { normalizeBrowserAddress } = require("./browser-navigation.cjs");

contextBridge.exposeInMainWorld("httprunnerBrowser", Object.freeze({
  normalizeAddress: value => normalizeBrowserAddress(value),
}));
