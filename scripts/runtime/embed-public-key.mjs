import crypto from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_RUNTIME_MANIFEST_URL =
  "https://github.com/win-123/httprunner-harness/releases/download/httprunner-runtime-latest/manifest.json";

function normalizePem(pem) {
  return typeof pem === "string" ? pem.replace(/\\n/g, "\n") : pem;
}

export function publicKeyFromEnvironment(env = process.env) {
  const privatePem = env.HTTPRUNNER_MANIFEST_PRIVATE_KEY;
  if (privatePem) {
    const privateKey = crypto.createPrivateKey(normalizePem(privatePem));
    if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("Runtime signing key must be Ed25519.");
    return crypto.createPublicKey(privateKey).export({ type: "spki", format: "pem" });
  }
  return env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEYS || env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY;
}

export function validatePublicKeys(value) {
  let values;
  if (Array.isArray(value)) values = value;
  else if (typeof value === "string" && value.trimStart().startsWith("[")) {
    try { values = JSON.parse(value); } catch { throw new Error("Runtime public key list must be a JSON array of PEM strings."); }
  } else values = [value];
  if (!Array.isArray(values) || values.length < 1 || values.length > 4) {
    throw new Error("Runtime trust anchor must contain between one and four Ed25519 public keys.");
  }
  const keys = values.map(value => {
    const pem = normalizePem(value);
    if (typeof pem !== "string" || !pem.includes("BEGIN PUBLIC KEY")) {
      throw new Error("HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY must contain Ed25519 public key PEM.");
    }
    let key;
    try { key = crypto.createPublicKey(pem); } catch { throw new Error("Runtime trust anchor contains an invalid public key PEM."); }
    if (key.asymmetricKeyType !== "ed25519") throw new Error("Runtime trust anchor keys must be Ed25519.");
    return key.export({ type: "spki", format: "pem" });
  });
  if (new Set(keys).size !== keys.length) throw new Error("Runtime trust anchor contains duplicate public keys.");
  return keys;
}

export function validatePublicKey(pem) {
  return validatePublicKeys(pem)[0];
}

export function validateManifestUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Runtime manifest URL must be a valid HTTPS URL.");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Runtime manifest URL must use HTTPS and must not contain credentials.");
  }
  return url.href;
}

export async function embedPublicKey({
  pem = publicKeyFromEnvironment(),
  manifestUrl = process.env.HTTPRUNNER_RUNTIME_MANIFEST_URL || DEFAULT_RUNTIME_MANIFEST_URL,
  nodePem = process.env.HTTPRUNNER_NODE_RUNTIME_MANIFEST_PUBLIC_KEY,
  nodeManifestUrl = process.env.HTTPRUNNER_NODE_RUNTIME_MANIFEST_URL,
  output = path.resolve("packages/httprunner-runtime/src/trust-anchor.mjs"),
} = {}) {
  const keys = validatePublicKeys(pem);
  const trustedManifestUrl = validateManifestUrl(manifestUrl);
  const hasNodeKey = nodePem !== undefined && nodePem !== null && nodePem !== "";
  const hasNodeUrl = nodeManifestUrl !== undefined && nodeManifestUrl !== null && nodeManifestUrl !== "";
  if (hasNodeKey !== hasNodeUrl) {
    throw new Error("Node runtime trust anchor requires both a public key and a manifest URL.");
  }
  const nodeKey = hasNodeKey ? validatePublicKey(nodePem) : null;
  if (nodeKey && keys.includes(nodeKey)) {
    throw new Error("Node runtime must use a distinct signing key from the HttpRunner runtime.");
  }
  const trustedNodeManifestUrl = hasNodeUrl ? validateManifestUrl(nodeManifestUrl) : null;
  const source = `// Generated during trusted desktop packaging. Do not edit by hand.\nexport const BUILT_IN_RUNTIME_PUBLIC_KEY = ${JSON.stringify(keys[0])};\nexport const BUILT_IN_RUNTIME_PUBLIC_KEYS = Object.freeze(${JSON.stringify(keys)});\nexport const BUILT_IN_RUNTIME_MANIFEST_URL = ${JSON.stringify(trustedManifestUrl)};\nexport const BUILT_IN_NODE_RUNTIME_PUBLIC_KEY = ${JSON.stringify(nodeKey)};\nexport const BUILT_IN_NODE_RUNTIME_MANIFEST_URL = ${JSON.stringify(trustedNodeManifestUrl)};\n`;
  await writeFile(output, source, { encoding: "utf8", mode: 0o600 });
  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  console.log(`Embedded ${validatePublicKeys(publicKeyFromEnvironment()).length} trusted HttpRunner runtime public key(s) in ${await embedPublicKey()}.`);
}
