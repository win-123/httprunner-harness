const MAX_HAR_ENTRIES = 10000;

export function parseHarDocument(document) {
  if (!document || typeof document !== "object" || !document.log || !Array.isArray(document.log.entries)) {
    throw new Error("Invalid HAR file: expected log.entries array.");
  }
  if (document.log.entries.length > MAX_HAR_ENTRIES) {
    throw new Error(`HAR contains too many requests (maximum ${MAX_HAR_ENTRIES}).`);
  }
  return document.log.entries.map((entry, index) => {
    const request = entry?.request;
    if (!request || typeof request !== "object" || typeof request.url !== "string") {
      return { index, valid: false, method: "?", url: "", domain: "", status: Number(entry?.response?.status) || 0, resourceType: entry?._resourceType || "other", time: Number(entry?.time) || 0, error: "Missing request URL." };
    }
    let parsed;
    try { parsed = new URL(request.url); } catch {
      return { index, valid: false, method: String(request.method || "GET").toUpperCase(), url: request.url, domain: "", status: Number(entry?.response?.status) || 0, resourceType: entry?._resourceType || "other", time: Number(entry?.time) || 0, error: "Invalid request URL." };
    }
    const valid = ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password;
    return {
      index, valid, method: String(request.method || "GET").toUpperCase(),
      url: request.url, domain: parsed.host,
      status: Number(entry?.response?.status) || 0,
      resourceType: String(entry?._resourceType || entry?._resourceTypeName || "other"),
      time: Number(entry?.time) || 0,
      error: valid ? "" : "Only HTTP(S) URLs without embedded credentials can be imported."
    };
  });
}

export function filterHarEntries(entries, { domain = "", method = "ALL", keyword = "" } = {}) {
  const domainNeedle = String(domain).trim().toLowerCase();
  const keywordNeedle = String(keyword).trim().toLowerCase();
  const methodNeedle = String(method).toUpperCase();
  return entries.filter(entry => entry.valid &&
    (!domainNeedle || entry.domain.toLowerCase().includes(domainNeedle)) &&
    (methodNeedle === "ALL" || entry.method === methodNeedle) &&
    (!keywordNeedle || entry.url.toLowerCase().includes(keywordNeedle) || entry.resourceType.toLowerCase().includes(keywordNeedle)));
}

export function buildHarTestcase(document, selectedIndices, { format = "yaml", name = "HAR imported testcases", redactSensitiveHeaders = true } = {}) {
  if (!Array.isArray(selectedIndices) || selectedIndices.length === 0) throw new Error("Select at least one request to convert.");
  if (!["yaml", "json"].includes(format)) throw new Error("Output format must be yaml or json.");
  const entries = document?.log?.entries;
  if (!Array.isArray(entries)) throw new Error("Invalid HAR file: expected log.entries array.");
  const unique = [...new Set(selectedIndices)];
  const steps = unique.map(index => {
    if (!Number.isInteger(index) || index < 0 || index >= entries.length) throw new Error("Selected request index is invalid.");
    const entry = entries[index];
    const request = entry?.request;
    if (!request || typeof request.url !== "string") throw new Error(`Request ${index + 1} is missing a URL.`);
    let parsed;
    try { parsed = new URL(request.url); } catch { throw new Error(`Request ${index + 1} has an invalid URL.`); }
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error(`Request ${index + 1} has an unsupported URL.`);

    const headers = {};
    for (const header of Array.isArray(request.headers) ? request.headers : []) {
      const key = String(header?.name || "").trim();
      if (!key || key.startsWith(":") || /^(host|content-length)$/i.test(key)) continue;
      const value = String(header?.value ?? "");
      const safeValue = redactSensitiveHeaders && /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token|x-access-token)$/i.test(key)
        ? "[REDACTED]"
        : value;
      headers[key] = Object.hasOwn(headers, key) ? `${headers[key]}, ${safeValue}` : safeValue;
    }
    const req = { method: String(request.method || "GET").toUpperCase(), url: request.url };
    if (Object.keys(headers).length) req.headers = headers;
    const postData = request.postData;
    if (postData) {
      const mime = String(postData.mimeType || "").toLowerCase();
      if (mime.includes("multipart/form-data")) {
        throw new Error("Request " + (index + 1) + " uses multipart/form-data; file and boundary data cannot yet be reconstructed safely.");
      }
      if (/^(application\/octet-stream|application\/pdf|image\/|audio\/|video\/)/.test(mime)) {
        throw new Error("Request " + (index + 1) + " has a binary body that cannot yet be reconstructed safely.");
      }
      if (typeof postData.text === "string" && postData.text.length) {
        if (mime.includes("application/json")) {
          try { req.json = JSON.parse(postData.text); }
          catch { req.data = postData.text; }
        } else {
          req.data = postData.text;
        }
      } else if (Array.isArray(postData.params) && postData.params.length) {
        const form = new URLSearchParams();
        for (const param of postData.params) {
          if (param?.name != null) form.append(String(param.name), String(param.value ?? ""));
        }
        req.data = form.toString();
      } else {
        throw new Error("Request " + (index + 1) + " has a body without usable text content.");
      }
    }
    return {
      name: `${index + 1}. ${req.method} ${parsed.pathname || "/"}`,
      request: req
    };
  });
  const testcase = {
    config: { name },
    teststeps: steps
  };
  // JSON is a valid YAML 1.2 document, so this dependency-free representation
  // is accepted by both JSON and YAML testcase readers.
  return { format, filename: format === "json" ? "har-imported.json" : "har-imported.yaml", content: JSON.stringify(testcase, null, 2), testcase, count: steps.length };
}
