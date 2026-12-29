import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { validatePublicKeys } from "./embed-public-key.mjs";


export function validateNodeSigningKeyPair(env = process.env) {
  const privatePem = env.HTTPRUNNER_NODE_RUNTIME_MANIFEST_PRIVATE_KEY?.replace(/\\\\n/g, "\\n");
  const publicPem = env.HTTPRUNNER_NODE_RUNTIME_MANIFEST_PUBLIC_KEY;
  if (!privatePem || !publicPem) {
    throw new Error("Configure HTTPRUNNER_NODE_RUNTIME_MANIFEST_PRIVATE_KEY (Actions secret) and HTTPRUNNER_NODE_RUNTIME_MANIFEST_PUBLIC_KEY (Actions variable) before publishing.");
  }
  let privateKey;
  try { privateKey = crypto.createPrivateKey(privatePem); }
  catch { throw new Error("Node runtime signing private key PEM is invalid."); }
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("Node runtime signing keys must both use Ed25519.");
  let configuredKey;
  try {
    configuredKey = crypto.createPublicKey(publicPem.replace(/\\\\n/g, "\\n"));
  } catch {
    throw new Error("Node runtime signing public key configuration is invalid.");
  }
  if (configuredKey.asymmetricKeyType !== "ed25519") throw new Error("Node runtime signing public key must use Ed25519.");
  const derived = crypto.createPublicKey(privateKey).export({ type: "spki", format: "pem" });
  const configured = configuredKey.export({ type: "spki", format: "pem" });
  if (configured !== derived) throw new Error("The configured Node runtime public key does not match the manifest signing private key.");
  return true;
}

export function validateSigningKeyPair(env = process.env) {
  const privatePem = env.HTTPRUNNER_MANIFEST_PRIVATE_KEY?.replace(/\\n/g, "\n");
  const publicValue = env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEYS || env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY;
  if (!privatePem || !publicValue) {
    throw new Error("Configure HTTPRUNNER_MANIFEST_PRIVATE_KEY (Actions secret) and HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY (Actions variable) before publishing.");
  }
  let privateKey;
  try { privateKey = crypto.createPrivateKey(privatePem); }
  catch { throw new Error("Runtime signing private key PEM is invalid."); }
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("Runtime signing keys must both use Ed25519.");
  let configuredKeys;
  try { configuredKeys = validatePublicKeys(publicValue); }
  catch { throw new Error("Runtime signing public key configuration is invalid."); }
  const derived = crypto.createPublicKey(privateKey).export({ type: "spki", format: "pem" });
  if (!configuredKeys.includes(derived)) throw new Error("The configured runtime public key list does not match the manifest signing private key.");
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  validateSigningKeyPair();
  validateNodeSigningKeyPair();
  console.log("HttpRunner and Node.js Ed25519 signing key pairs match their embedded trust anchors.");
}
