// @effect-diagnostics nodeBuiltinImport:off -- Reads the bundled skill files from disk.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { bundledSkillsDir } from "./bundledSkills.ts";

const PLAN_SECTIONS = ["Goal", "Constraints", "Files", "Steps", "Risks", "Verification"];

describe("bundled skills", () => {
  it("ships the plan skill next to the other bundled skills", async () => {
    const entries = await NodeFSP.readdir(bundledSkillsDir, { withFileTypes: true });
    const skills = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    expect(skills).toContain("plan");
    expect(skills).toContain("goal");

    const body = await NodeFSP.readFile(
      NodePath.join(bundledSkillsDir, "plan", "SKILL.md"),
      "utf8",
    );
    expect(body).toMatch(/^---\nname: plan\n/);
    expect(body).toMatch(/\ndescription: >\n/);
    for (const section of PLAN_SECTIONS) expect(body).toContain(`**${section}**`);
  });
});
