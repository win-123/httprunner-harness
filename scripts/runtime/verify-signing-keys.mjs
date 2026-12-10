import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import path from "node:path";

export function validateSigningKeyPair(env = process.env) {
  const privatePem = env.HTTPRUNNER_MANIFEST_PRIVATE_KEY?.replace(/\\\\n/g, "\\n");
  const publicPem = env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY?.replace(/\\\\n/g, "\\n");
  if (!privatePem || !publicPem) {
    throw new Error("Configure both HTTPRUNNER_MANIFEST_PRIVATE_KEY (Actions secret) and HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY (Actions variable) before publishing.");
  }

  let privateKey;
  let configuredPublicKey;
  try {
    privateKey = crypto.createPrivateKey(privatePem);
    configuredPublicKey = crypto.createPublicKey(publicPem);
  } catch {
    throw new Error("Runtime signing key PEM is invalid.");
  }

  if (privateKey.asymmetricKeyType !== "ed25519" || configuredPublicKey.asymmetricKeyType !== "ed25519") {
    throw new Error("Runtime signing keys must both use Ed25519.");
  }

  const derivedPublicPem = crypto.createPublicKey(privateKey).export({ type: "spki", format: "pem" });
  const configuredPublicPem = configuredPublicKey.export({ type: "spki", format: "pem" });
  if (derivedPublicPem !== configuredPublicPem) {
    throw new Error("The configured runtime public key does not match the manifest signing private key.");
  }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  validateSigningKeyPair();
  console.log("Runtime Ed25519 signing key pair is present and matches.");
}
