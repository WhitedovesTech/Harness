import { expect, it } from "vite-plus/test";

import { taskPrompt } from "./delegatedTaskModes.ts";
import { readHandoffReport } from "../orchestration-v2/handoff.ts";

it("preserves legacy prompts and sends structured checkout details when supplied", () => {
  expect(taskPrompt({ task: "Fix lexer" })).toBe("Fix lexer");
  const prompt = taskPrompt({
    task: "Fix lexer",
    brief: {
      paths: ["src/lexer.ts"],
      constraints: ["Keep the API"],
      doneCriteria: ["Lexer test passes"],
      parent: { branch: "feat/lexer", commit: "abc123" },
    },
  });
  expect(prompt).toContain('"goal": "Fix lexer"');
  expect(prompt).toContain('"commit": "abc123"');
  expect(prompt).toContain("testsRun");
});

it("extracts a validated child report while allowing plain-text results", () => {
  const report = {
    status: "completed",
    summary: "Fixed lexer",
    workspace: { branch: "feat/lexer", commit: "abc123" },
    filesChanged: ["src/lexer.ts"],
    testsRun: ["lexer.test.ts"],
    openIssues: [],
  };
  expect(readHandoffReport(`Done\n\n\`\`\`handoff\n${JSON.stringify(report)}\n\`\`\`\n`)).toEqual(
    report,
  );
  expect(readHandoffReport("Legacy prose")).toBeUndefined();
  expect(readHandoffReport("```handoff\n{}\n```")).toBeUndefined();
});
