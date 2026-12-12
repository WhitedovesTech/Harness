import { expect, it } from "vite-plus/test";
import { parseMcpEnvironment } from "./mcpEnvironment.logic";

it("parses environment assignments and skips blank lines", () => {
  expect(parseMcpEnvironment("FOO=bar\n\nTOKEN=a=b")).toEqual({ FOO: "bar", TOKEN: "a=b" });
});

it("rejects lines without a key and value separator", () => {
  expect(parseMcpEnvironment("INVALID")).toBeNull();
  expect(parseMcpEnvironment("=value")).toBeNull();
});
