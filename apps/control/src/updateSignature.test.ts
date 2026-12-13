// @effect-diagnostics-next-line nodeBuiltinImport:off -- Read and modify isolated test fixtures.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Generate a mismatched key identifier.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Construct temporary fixture paths.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";
import { verifyUpdateSignature } from "./updateSignature.ts";

const dir = new URL("./__fixtures__/update-signature/", import.meta.url);
const publicKey = NodeFS.readFileSync(new URL("test.key.pub", dir), "utf8").trim();
const signature = NodeFS.readFileSync(new URL("artifact.bin.sig", dir), "utf8").trim();
const artifactPath = NodeURL.fileURLToPath(new URL("artifact.bin", dir));
const input = {
  publicKey,
  signature,
  artifactPath,
  expected: { filename: "artifact.bin", version: "9.9.9" },
};

describe("update signatures", () => {
  it("verifies the signed artifact and authenticated metadata", async () => {
    expect(await verifyUpdateSignature(input)).toBe("ok");
    expect(
      await verifyUpdateSignature({ ...input, expected: { ...input.expected, version: "1.0.0" } }),
    ).toBe("metadata_mismatch");
    expect(
      await verifyUpdateSignature({ ...input, expected: { ...input.expected, filename: "other" } }),
    ).toBe("metadata_mismatch");
    expect(await verifyUpdateSignature({ ...input, signature: "invalid!" })).toBe("malformed");
    expect(
      await verifyUpdateSignature({
        ...input,
        signature: Buffer.from("bad wrapper").toString("base64"),
      }),
    ).toBe("malformed");
    const keyBox = Buffer.from(publicKey, "base64").toString().split("\n");
    const keyPacket = Buffer.from(keyBox[1]!, "base64");
    NodeCrypto.randomFillSync(keyPacket, 2, 8);
    keyBox[1] = keyPacket.toString("base64");
    expect(
      await verifyUpdateSignature({
        ...input,
        publicKey: Buffer.from(keyBox.join("\n")).toString("base64"),
      }),
    ).toBe("bad_signature");
    const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "update-signature-"));
    try {
      const altered = NodePath.join(temp, "artifact.bin");
      NodeFS.writeFileSync(altered, "modified");
      expect(await verifyUpdateSignature({ ...input, artifactPath: altered })).toBe(
        "bad_signature",
      );
    } finally {
      NodeFS.rmSync(temp, { recursive: true, force: true });
    }
    const box = Buffer.from(signature, "base64").toString();
    const modified = Buffer.from(box.replace("version:9.9.9", "version:1.0.0")).toString("base64");
    expect(await verifyUpdateSignature({ ...input, signature: modified })).toBe("bad_signature");
    const parts = box.split("\n");
    const packet = Buffer.from(parts[1]!, "base64");
    packet[1] = 100;
    parts[1] = packet.toString("base64");
    expect(
      await verifyUpdateSignature({
        ...input,
        signature: Buffer.from(parts.join("\n")).toString("base64"),
      }),
    ).toBe("malformed");
  });
});
