import net from "node:net";

// HttpRunner's pinned BrowserDriver talks to its local browser agent on port 8093.
// This probe deliberately checks only loopback TCP reachability; it does not
// create a browser session or claim that a compatible browser/driver is ready.
export async function inspectBrowserAgent({ port = 8093, timeoutMs = 1200 } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Browser agent port must be an integer between 1 and 65535.");
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) {
    throw new Error("Browser agent probe timeout must be between 1 and 10000 ms.");
  }

  return await new Promise(resolve => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve({ host: "127.0.0.1", port, ...result });
    };
    const timer = setTimeout(() => finish({
      available: false,
      code: "BROWSER_AGENT_TIMEOUT",
      message: `本机浏览器服务连接超时（127.0.0.1:${port}）。`
    }), timeoutMs);
    socket.once("connect", () => finish({
      available: true,
      code: "BROWSER_AGENT_PORT_OPEN",
      message: "浏览器服务端口可连接；仍需验证浏览器创建、驱动和页面操作。"
    }));
    socket.once("error", error => finish({
      available: false,
      code: error.code || "BROWSER_AGENT_UNAVAILABLE",
      message: `未检测到本机浏览器服务（127.0.0.1:${port}）：${error.code || error.message}。当前检查仅确认服务端口，不会自动安装浏览器或驱动。`
    }));
  });
}
