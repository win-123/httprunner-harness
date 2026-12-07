import crypto from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function publicKeyFromEnvironment(env = process.env) {
  const privatePem = env.HTTPRUNNER_MANIFEST_PRIVATE_KEY;
  if (privatePem) {
    const derived = crypto.createPublicKey(privateKeyFromEnvironment(env)).export({ type: "spki", format: "pem" });
    const configured = env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY;
    if (configured && validatePublicKey(configured) !== derived) {
      throw new Error("HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY does not match HTTPRUNNER_MANIFEST_PRIVATE_KEY.");
    }
    return derived;
  }
  return env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY;
}

export function privateKeyFromEnvironment(env = process.env) {
  const pem = env.HTTPRUNNER_MANIFEST_PRIVATE_KEY;
  if (typeof pem !== "string" || !pem.trim()) {
    throw new Error("GitHub Actions secret HTTPRUNNER_MANIFEST_PRIVATE_KEY is required for runtime manifest signing.");
  }
  let key;
  try { key = crypto.createPrivateKey(pem.replace(/\\n/g, "\n")); }
  catch { throw new Error("HTTPRUNNER_MANIFEST_PRIVATE_KEY must be a valid PEM private key."); }
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("HTTPRUNNER_MANIFEST_PRIVATE_KEY must be an Ed25519 private key.");
  }
  return key;
}

export function validatePublicKey(pem) {
  if (typeof pem !== "string" || !pem.includes("BEGIN PUBLIC KEY")) {
    throw new Error("HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY must contain an Ed25519 public key PEM.");
  }
  const key = crypto.createPublicKey(pem);
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("Runtime trust anchor must be Ed25519.");
  }
  return key.export({ type: "spki", format: "pem" });
}

export async function embedPublicKey({
  pem = publicKeyFromEnvironment(),
  output = path.resolve("packages/httprunner-runtime/src/trust-anchor.mjs"),
} = {}) {
  const normalized = validatePublicKey(pem);
  const source = `// Generated during trusted desktop packaging. Do not edit by hand.\nexport const BUILT_IN_RUNTIME_PUBLIC_KEY = ${JSON.stringify(normalized)};\n`;
  await writeFile(output, source, { encoding: "utf8", mode: 0o600 });
  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  console.log(`Embedded trusted HttpRunner runtime public key in ${await embedPublicKey()}.`);
}
