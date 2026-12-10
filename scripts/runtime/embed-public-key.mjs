import crypto from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function publicKeyFromEnvironment(env = process.env) {
  const privatePem = env.HTTPRUNNER_MANIFEST_PRIVATE_KEY;
  if (privatePem) {
    const privateKey = crypto.createPrivateKey(privatePem.replace(/\\n/g, "\n"));
    if (privateKey.asymmetricKeyType !== "ed25519") {
      throw new Error("Runtime signing key must be Ed25519.");
    }
    return crypto.createPublicKey(privateKey).export({ type: "spki", format: "pem" });
  }
  return env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY;
}

export function validatePublicKey(pem) {
  const normalizedPem = typeof pem === "string" ? pem.replace(/\\n/g, "\n") : pem;
  if (typeof normalizedPem !== "string" || !normalizedPem.includes("BEGIN PUBLIC KEY")) {
    throw new Error("HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY must contain an Ed25519 public key PEM.");
  }
  const key = crypto.createPublicKey(normalizedPem);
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
  const source = `// Generated during trusted desktop packaging. Do not edit by hand.\\nexport const BUILT_IN_RUNTIME_PUBLIC_KEY = ${JSON.stringify(normalized)};\\n`;
  await writeFile(output, source, { encoding: "utf8", mode: 0o600 });
  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  console.log(`Embedded trusted HttpRunner runtime public key in ${await embedPublicKey()}.`);
}
