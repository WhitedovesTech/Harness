// @effect-diagnostics nodeBuiltinImport:off -- Syncs bundled skill files on the host.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import packageJson from "../../package.json" with { type: "json" };
import { compareExactServiceVersions, isExactServiceVersion } from "../cloud/serviceProtocol.ts";

export const bundledSkillsDir = NodeURL.fileURLToPath(
  new URL(import.meta.url.endsWith(".ts") ? "../../../../skills/" : "./skills/", import.meta.url),
);

interface SeededSkill {
  readonly hash: string;
  readonly version: string;
  readonly mtime: number;
  readonly mirrors: Record<string, string>;
}

async function lstatIfPresent(target: string) {
  try {
    return await NodeFSP.lstat(target);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    return undefined;
  }
}

async function readSkill(dir: string) {
  const stat = await lstatIfPresent(dir);
  if (!stat?.isDirectory()) return undefined;
  const files = new Map<string, Buffer>();
  const directories: string[] = [];
  let mtime = 0;
  const entries = await NodeFSP.readdir(dir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    const file = NodePath.join(entry.parentPath, entry.name);
    const relative = NodePath.relative(dir, file).split(NodePath.sep).join("/");
    if (entry.isDirectory()) {
      directories.push(relative);
      continue;
    }
    if (!entry.isFile()) return undefined;
    const [content, fileStat] = await Promise.all([NodeFSP.readFile(file), NodeFSP.stat(file)]);
    files.set(relative, content);
    mtime = Math.max(mtime, fileStat.mtimeMs);
  }
  if (!files.has("SKILL.md")) return undefined;
  const hash = NodeCrypto.createHash("sha256").update(JSON.stringify(directories.sort()));
  for (const name of [...files.keys()].sort()) {
    const content = files.get(name)!;
    hash.update(JSON.stringify([name, content.length])).update(content);
  }
  return { hash: hash.digest("hex"), mtime, files, directories };
}

async function replaceSkill(
  dest: string,
  next: NonNullable<Awaited<ReturnType<typeof readSkill>>>,
  previousHash?: string,
): Promise<boolean> {
  const staging = await NodeFSP.mkdtemp(NodePath.join(NodePath.dirname(dest), ".ocean-skill-"));
  const replacement = NodePath.join(staging, "new");
  const backup = NodePath.join(staging, "old");
  let keepBackup = false;
  try {
    for (const directory of next.directories) {
      await NodeFSP.mkdir(NodePath.join(replacement, directory), { recursive: true });
    }
    for (const [relative, content] of next.files) {
      const file = NodePath.join(replacement, relative);
      await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
      await NodeFSP.writeFile(file, content);
    }
    if (previousHash === undefined) {
      if (await lstatIfPresent(dest)) return false;
    } else {
      if ((await readSkill(dest))?.hash !== previousHash) return false;
      await NodeFSP.rename(dest, backup);
      keepBackup = true;
    }
    try {
      await NodeFSP.rename(replacement, dest);
      keepBackup = false;
    } catch (cause) {
      if (keepBackup) {
        await NodeFSP.rename(backup, dest);
        keepBackup = false;
      }
      throw cause;
    }
    return true;
  } finally {
    if (!keepBackup) await NodeFSP.rm(staging, { recursive: true, force: true });
  }
}

function isNewer(sourceMtime: number, seeded: SeededSkill) {
  const version = packageJson.version;
  return version !== seeded.version &&
    isExactServiceVersion(version) &&
    isExactServiceVersion(seeded.version)
    ? compareExactServiceVersions(version, seeded.version) > 0
    : sourceMtime > seeded.mtime;
}

export async function syncBundledSkills(input: {
  readonly source: string;
  readonly destination: string;
  readonly cliSkillDirs: ReadonlyArray<string>;
  readonly recordWrite?: ((file: string) => Promise<void>) | undefined;
}): Promise<ReadonlySet<string>> {
  const manifestPath = NodePath.join(input.destination, ".ocean-bundled-skills.json");
  let previous = (await lstatIfPresent(manifestPath))
    ? await NodeFSP.readFile(manifestPath, "utf8")
    : "{}";
  const manifest = new Map(Object.entries(JSON.parse(previous) as Record<string, SeededSkill>));
  const saveManifest = async () => {
    const serialized = `${JSON.stringify(Object.fromEntries(manifest), null, 2)}\n`;
    if (serialized === previous || (manifest.size === 0 && previous === "{}")) return;
    const temporary = `${manifestPath}.tmp`;
    await NodeFSP.writeFile(temporary, serialized);
    await NodeFSP.rename(temporary, manifestPath);
    previous = serialized;
  };
  const sourceEntries = (await lstatIfPresent(input.source))?.isDirectory()
    ? await NodeFSP.readdir(input.source, { withFileTypes: true })
    : [];

  for (const entry of sourceEntries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const source = await readSkill(NodePath.join(input.source, entry.name));
    if (!source) continue;
    const dest = NodePath.join(input.destination, entry.name);
    const seeded = manifest.get(entry.name);
    if (seeded) {
      const current = await readSkill(dest);
      if (current?.hash !== seeded.hash || !isNewer(source.mtime, seeded)) continue;
      if (source.hash !== current.hash && !(await replaceSkill(dest, source, current.hash)))
        continue;
    } else {
      const existingCli = await Promise.all(
        input.cliSkillDirs.map((dir) => lstatIfPresent(NodePath.join(dir, entry.name))),
      );
      if (existingCli.some(Boolean) || !(await replaceSkill(dest, source))) continue;
    }
    manifest.set(entry.name, {
      hash: source.hash,
      mtime: source.mtime,
      version: packageJson.version,
      mirrors: seeded?.mirrors ?? {},
    });
    await input.recordWrite?.(dest);
  }
  await saveManifest();

  for (const [name, seeded] of manifest) {
    if (NodePath.basename(name) !== name || name.startsWith(".")) continue;
    const dest = NodePath.join(input.destination, name);
    const canonical = await readSkill(dest);
    const removed = canonical === undefined && !(await lstatIfPresent(dest));
    for (const dir of input.cliSkillDirs) {
      const mirror = NodePath.join(dir, name);
      const previousHash = seeded.mirrors[dir];
      const current = await readSkill(mirror);
      if (removed && previousHash !== undefined && current?.hash === previousHash) {
        await NodeFSP.rm(mirror, { recursive: true });
        delete seeded.mirrors[dir];
      }
      if (!canonical || canonical.hash === current?.hash) continue;
      if (current !== undefined && current.hash !== previousHash) continue;
      await NodeFSP.mkdir(dir, { recursive: true });
      if (await replaceSkill(mirror, canonical, current?.hash)) {
        seeded.mirrors[dir] = canonical.hash;
      }
    }
  }
  await saveManifest();

  const notices = "THIRD_PARTY_NOTICES.md";
  if (sourceEntries.some((entry) => entry.isFile() && entry.name === notices)) {
    const source = await NodeFSP.readFile(NodePath.join(input.source, notices));
    const dest = NodePath.join(input.destination, notices);
    const current = (await lstatIfPresent(dest))?.isFile()
      ? await NodeFSP.readFile(dest)
      : undefined;
    if (!current?.equals(source) && (current || !(await lstatIfPresent(dest)))) {
      await NodeFSP.writeFile(dest, source);
    }
  }
  return new Set(manifest.keys());
}
