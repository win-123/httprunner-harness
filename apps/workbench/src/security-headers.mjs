import crypto from "node:crypto";

export function createWorkbenchSecurityHeaders(html) {
  if (typeof html !== "string") throw new TypeError("Workbench HTML must be a string.");
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
  const scriptSources = scripts.map(([, attributes, source]) => {
    if (/(?:^|\s)src\s*=/i.test(attributes)) return null;
    const digest = crypto.createHash("sha256").update(source, "utf8").digest("base64");
    return "'sha256-" + digest + "'";
  }).filter(Boolean);
  const scriptPolicy = ["'self'", ...scriptSources].join(" ");
  return {
    "content-security-policy": [
      "default-src 'self'",
      "script-src " + scriptPolicy,
      "script-src-attr 'none'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
  };
}

export function createReportPreviewSecurityHeaders() {
  return {
    "content-security-policy": [
      "sandbox allow-scripts",
      "default-src 'self' data: blob:",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "media-src 'self' data: blob:",
      "connect-src 'none'",
      "form-action 'none'",
      "frame-src 'none'",
      "object-src 'none'",
      "base-uri 'none'",
    ].join("; "),
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
}
