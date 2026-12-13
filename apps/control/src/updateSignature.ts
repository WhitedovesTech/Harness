// @effect-diagnostics-next-line nodeBuiltinImport:off -- Minisign verification needs Node's Ed25519 and BLAKE2b APIs.
import * as NodeCrypto from "node:crypto";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Stream the artifact through the Node hash.
import * as NodeFS from "node:fs";

function decode(value: string) {
  const bytes = Buffer.from(value, "base64");
  if (!value || bytes.toString("base64") !== value) throw new Error("Invalid base64");
  return bytes;
}

function lines(value: string, count: number) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(decode(value));
  const parts = text.split(/\r?\n/);
  if (parts.at(-1) === "") parts.pop();
  if (parts.length !== count || parts.some((part) => part.includes("\r")))
    throw new Error("Invalid box");
  return parts;
}

export function parsePublicKey(value: string) {
  const parts = lines(value, 2);
  if (!parts[0]!.startsWith("untrusted comment: ")) throw new Error("Invalid comment");
  const packet = decode(parts[1]!);
  if (packet.length !== 42 || packet.subarray(0, 2).toString() !== "Ed")
    throw new Error("Invalid key");
  return {
    id: packet.subarray(2, 10),
    key: NodeCrypto.createPublicKey({
      key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), packet.subarray(10)]),
      format: "der",
      type: "spki",
    }),
  };
}

export function parseSignature(value: string) {
  const parts = lines(value, 4);
  if (!parts[0]!.startsWith("untrusted comment: ") || !parts[2]!.startsWith("trusted comment: "))
    throw new Error("Invalid comment");
  const packet = decode(parts[1]!);
  const global = decode(parts[3]!);
  if (packet.length !== 74 || packet.subarray(0, 2).toString() !== "ED" || global.length !== 64)
    throw new Error("Invalid signature");
  return {
    id: packet.subarray(2, 10),
    signature: packet.subarray(10),
    comment: parts[2]!.slice("trusted comment: ".length),
    global,
  };
}

export async function verifyUpdateSignature(input: {
  publicKey: string;
  signature: string;
  artifactPath: string;
  expected: { filename: string; version: string };
}): Promise<"ok" | "bad_signature" | "malformed" | "metadata_mismatch"> {
  let key: ReturnType<typeof parsePublicKey>;
  let sig: ReturnType<typeof parseSignature>;
  try {
    key = parsePublicKey(input.publicKey);
    sig = parseSignature(input.signature);
  } catch {
    return "malformed";
  }
  if (!key.id.equals(sig.id)) return "bad_signature";
  const hash = NodeCrypto.createHash("blake2b512");
  for await (const chunk of NodeFS.createReadStream(input.artifactPath)) hash.update(chunk);
  if (
    !NodeCrypto.verify(null, hash.digest(), key.key, sig.signature) ||
    !NodeCrypto.verify(
      null,
      Buffer.concat([sig.signature, Buffer.from(sig.comment)]),
      key.key,
      sig.global,
    )
  )
    return "bad_signature";
  const fields = new Map<string, string>();
  for (const field of sig.comment.split("\t")) {
    const colon = field.indexOf(":");
    if (colon < 1 || fields.has(field.slice(0, colon))) return "metadata_mismatch";
    fields.set(field.slice(0, colon), field.slice(colon + 1));
  }
  return fields.get("file") === input.expected.filename &&
    fields.get("version") === input.expected.version
    ? "ok"
    : "metadata_mismatch";
}
