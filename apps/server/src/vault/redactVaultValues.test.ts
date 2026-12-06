import { assert, it } from "@effect/vitest";

import { redactVaultValues } from "./VaultRunner.ts";

it("replaces every occurrence, longest value first", () => {
  const secrets = [
    { name: "short", value: "abc" },
    { name: "long", value: "abcdef" },
  ];
  assert.strictEqual(
    redactVaultValues("x abcdef y abc z abcdef", secrets),
    "x [redacted:long] y [redacted:short] z [redacted:long]",
  );
});

it("treats regular-expression characters in a value literally", () => {
  assert.strictEqual(
    redactVaultValues("a.*b and aXXb", [{ name: "odd", value: "a.*b" }]),
    "[redacted:odd] and aXXb",
  );
});

it("matches a multi-line value whichever newline the output uses", () => {
  assert.strictEqual(
    redactVaultValues("start\r\nline1\r\nline2\r\nend", [{ name: "key", value: "line1\nline2" }]),
    "start\r\n[redacted:key]\r\nend",
  );
});

it("returns the text unchanged without secrets", () => {
  assert.strictEqual(redactVaultValues("nothing here", []), "nothing here");
});
