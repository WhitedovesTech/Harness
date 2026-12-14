// NTREA: Reads the key id from a Tauri minisign box (base64 of the text box) so the release
// builder can refuse a manifest signed by a key the shell will not trust.

/**
 * Returns the hex key id from a box's packet line: `Ed` (public key, 42 bytes) or `ED`
 * (signature, 74 bytes), followed by the 8-byte key id.
 */
export function minisignKeyId(boxBase64, packetTag, packetLength) {
  const lines = Buffer.from(boxBase64.trim(), "base64").toString("utf8").split(/\r?\n/);
  const packet = Buffer.from(lines[1] ?? "", "base64");
  if (!lines[0]?.startsWith("untrusted comment: ") || packet.length !== packetLength) {
    throw new Error("Not a minisign box.");
  }
  if (packet.subarray(0, 2).toString() !== packetTag)
    throw new Error("Unexpected minisign packet.");
  return packet.subarray(2, 10).toString("hex");
}
