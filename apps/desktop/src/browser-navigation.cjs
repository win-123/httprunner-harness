const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);

/**
 * Convert an address-bar value into a safe absolute web URL.
 * Bare hostnames default to HTTPS; non-web protocols are rejected.
 */
function normalizeBrowserAddress(value) {
  if (typeof value !== "string") throw new TypeError("网址必须是文本。");
  const input = value.trim();
  if (!input) throw new Error("请输入网址。");
  const candidate = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(input) ? input : "https://" + input;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error("请输入有效的网址。");
  }
  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new Error("为安全起见，内置浏览器仅允许访问 HTTP/HTTPS 网页。");
  }
  if (!url.hostname) throw new Error("网址必须包含有效的主机名。");
  return url.href;
}

module.exports = { normalizeBrowserAddress };
