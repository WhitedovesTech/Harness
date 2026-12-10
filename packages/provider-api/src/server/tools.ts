// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - The tool loop is Promise-based and runs commands directly with a kill timer.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { ToolSpec } from "./types.ts";

export type ToolKind = "command" | "file-change" | "file-read" | "mcp";

export interface ToolResult {
  readonly content: string;
  readonly isError: boolean;
  readonly exitCode?: number;
}

export interface ToolContext {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly signal: AbortSignal;
  readonly platform: NodeJS.Platform;
  readonly onOutput?: ((chunk: string) => void) | undefined;
}

export interface ToolDefinition {
  readonly spec: ToolSpec;
  readonly kind: ToolKind;
  readonly run: (args: Record<string, unknown>, context: ToolContext) => Promise<ToolResult>;
}

export const BASH_DEFAULT_TIMEOUT_MS = 120_000;
export const BASH_MAX_TIMEOUT_MS = 600_000;
export const OUTPUT_CHAR_LIMIT = 30_000;
const READ_CHAR_LIMIT = 200_000;
const READ_LINE_LIMIT = 2_000;

const ok = (content: string): ToolResult => ({ content, isError: false });
const fail = (content: string): ToolResult => ({ content, isError: true });

const stringArg = (args: Record<string, unknown>, key: string): string | undefined =>
  typeof args[key] === "string" ? (args[key] as string) : undefined;

/** Keeps the start and end of long output, where errors and results usually are. */
export const capOutput = (text: string, limit = OUTPUT_CHAR_LIMIT): string => {
  if (text.length <= limit) return text;
  const head = Math.floor(limit * 0.4);
  const tail = limit - head;
  return `${text.slice(0, head)}\n… [${text.length - limit} characters omitted] …\n${text.slice(-tail)}`;
};

export const resolveToolPath = (cwd: string, path: string): string => NodePath.resolve(cwd, path);

export const isInsideRoots = (roots: ReadonlyArray<string>, target: string): boolean =>
  roots.some((root) => {
    const relative = NodePath.relative(NodePath.resolve(root), target);
    return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
  });

export interface ShellSpec {
  readonly command: string;
  readonly args: (script: string) => ReadonlyArray<string>;
  readonly family: "powershell" | "cmd" | "posix";
}

/** Windows follows the terminal's order: pwsh, Windows PowerShell, then cmd. */
export const shellCandidates = (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): ReadonlyArray<ShellSpec> => {
  if (platform === "win32") {
    const powershell = (command: string): ShellSpec => ({
      command,
      family: "powershell",
      args: (script) => ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    });
    const cmd = (command: string): ShellSpec => ({
      command,
      family: "cmd",
      args: (script) => ["/d", "/s", "/c", script],
    });
    return [
      powershell("pwsh.exe"),
      powershell("powershell.exe"),
      ...(env.ComSpec ? [cmd(env.ComSpec)] : []),
      cmd("cmd.exe"),
    ];
  }
  const posix = (command: string): ShellSpec => ({
    command,
    family: "posix",
    args: (script) => ["-c", script],
  });
  return [posix("/bin/bash"), posix("bash"), posix("/bin/sh")];
};

export const shellFamily = (platform: NodeJS.Platform): ShellSpec["family"] =>
  platform === "win32" ? "powershell" : "posix";

const killTree = (child: NodeChildProcess.ChildProcess, platform: NodeJS.Platform) => {
  if (child.pid === undefined || child.exitCode !== null) return;
  try {
    if (platform === "win32") {
      NodeChildProcess.spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
      }).on("error", () => child.kill());
    } else {
      process.kill(-child.pid, "SIGKILL");
    }
  } catch {
    child.kill("SIGKILL");
  }
};

const spawnShell = (script: string, context: ToolContext, timeoutMs: number): Promise<ToolResult> =>
  new Promise((resolve) => {
    const candidates = shellCandidates(context.platform, context.env);
    const attempt = (index: number) => {
      const shell = candidates[index];
      if (!shell) {
        resolve(fail("No usable shell was found on this machine."));
        return;
      }
      let child: NodeChildProcess.ChildProcess;
      try {
        child = NodeChildProcess.spawn(shell.command, [...shell.args(script)], {
          cwd: context.cwd,
          env: context.env,
          stdio: ["ignore", "pipe", "pipe"],
          detached: context.platform !== "win32",
          windowsHide: true,
        });
      } catch {
        attempt(index + 1);
        return;
      }
      let output = "";
      let settled = false;
      let timedOut = false;
      let aborted = false;
      const finish = (result: ToolResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        context.signal.removeEventListener("abort", onAbort);
        resolve(result);
      };
      const onData = (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        // Bound memory for runaway output; the tail matters most.
        output = (output + text).slice(-OUTPUT_CHAR_LIMIT * 4);
        context.onOutput?.(text);
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      const onAbort = () => {
        aborted = true;
        killTree(child, context.platform);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child, context.platform);
      }, timeoutMs);
      if (context.signal.aborted) onAbort();
      else context.signal.addEventListener("abort", onAbort, { once: true });
      child.once("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" && !settled) {
          settled = true;
          clearTimeout(timer);
          context.signal.removeEventListener("abort", onAbort);
          attempt(index + 1);
        } else {
          finish(fail(`Could not run the command: ${error.message}`));
        }
      });
      child.once("close", (code) => {
        const text = capOutput(output.trim());
        if (aborted) finish({ content: `${text}\n[interrupted]`.trim(), isError: true });
        else if (timedOut)
          finish({
            content:
              `${text}\n[timed out after ${Math.round(timeoutMs / 1000)}s and was killed]`.trim(),
            isError: true,
          });
        else
          finish({
            content: `${text}${text ? "\n" : ""}[exit code ${code ?? "unknown"}]`,
            isError: code !== 0,
            exitCode: code ?? -1,
          });
      });
    };
    attempt(0);
  });

const bashDescription = (platform: NodeJS.Platform) =>
  platform === "win32"
    ? "Run a PowerShell command in the workspace and return its combined output and exit code. Long output is truncated; the command is killed after the timeout."
    : "Run a bash command in the workspace and return its combined output and exit code. Long output is truncated; the command is killed after the timeout.";

export const makeBashTool = (platform: NodeJS.Platform): ToolDefinition => ({
  kind: "command",
  spec: {
    name: "bash",
    description: bashDescription(platform),
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The command to run." },
        timeout_ms: {
          type: "integer",
          description: `Optional timeout in milliseconds (default ${BASH_DEFAULT_TIMEOUT_MS}, max ${BASH_MAX_TIMEOUT_MS}).`,
        },
      },
      required: ["command"],
    },
  },
  run: (args, context) => {
    const command = stringArg(args, "command");
    if (!command?.trim()) return Promise.resolve(fail("`command` is required."));
    const requested = typeof args.timeout_ms === "number" ? args.timeout_ms : undefined;
    const timeout = Math.min(
      Math.max(requested ?? BASH_DEFAULT_TIMEOUT_MS, 1_000),
      BASH_MAX_TIMEOUT_MS,
    );
    return spawnShell(command, context, timeout);
  },
});

const readFileTool: ToolDefinition = {
  kind: "file-read",
  spec: {
    name: "read_file",
    description:
      "Read a text file. Relative paths resolve against the workspace. Use offset and limit (in lines) for large files.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        offset: { type: "integer", description: "First line to return, starting at 1." },
        limit: { type: "integer", description: "Maximum number of lines to return." },
      },
      required: ["path"],
    },
  },
  run: async (args, context) => {
    const path = stringArg(args, "path");
    if (!path) return fail("`path` is required.");
    try {
      const text = await NodeFSP.readFile(resolveToolPath(context.cwd, path), "utf8");
      const lines = text.split("\n");
      const start = Math.max(1, typeof args.offset === "number" ? Math.floor(args.offset) : 1);
      const limit = Math.min(
        READ_LINE_LIMIT,
        typeof args.limit === "number" ? Math.max(1, Math.floor(args.limit)) : READ_LINE_LIMIT,
      );
      const slice = lines.slice(start - 1, start - 1 + limit).join("\n");
      const more = start - 1 + limit < lines.length;
      const body = slice.length > READ_CHAR_LIMIT ? slice.slice(0, READ_CHAR_LIMIT) : slice;
      const truncated = more || body.length < slice.length;
      return ok(
        truncated
          ? `${body}\n[truncated: file has ${lines.length} lines; continue with offset ${start + limit}]`
          : body,
      );
    } catch (error) {
      return fail(`Cannot read ${path}: ${(error as Error).message}`);
    }
  },
};

const writeFileTool: ToolDefinition = {
  kind: "file-change",
  spec: {
    name: "write_file",
    description:
      "Create a file or replace it entirely with `content`. Parent folders are created. Prefer edit_file for small changes.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"],
    },
  },
  run: async (args, context) => {
    const path = stringArg(args, "path");
    const content = stringArg(args, "content");
    if (!path || content === undefined) return fail("`path` and `content` are required.");
    try {
      const target = resolveToolPath(context.cwd, path);
      await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
      await NodeFSP.writeFile(target, content, "utf8");
      return ok(`Wrote ${content.length} characters to ${path}.`);
    } catch (error) {
      return fail(`Cannot write ${path}: ${(error as Error).message}`);
    }
  },
};

const editFileTool: ToolDefinition = {
  kind: "file-change",
  spec: {
    name: "edit_file",
    description:
      "Replace an exact string in a file. `old_string` must match exactly once (including whitespace) unless `replace_all` is true.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        old_string: { type: "string" },
        new_string: { type: "string" },
        replace_all: { type: "boolean" },
      },
      required: ["path", "old_string", "new_string"],
    },
  },
  run: async (args, context) => {
    const path = stringArg(args, "path");
    const oldString = stringArg(args, "old_string");
    const newString = stringArg(args, "new_string");
    if (!path || oldString === undefined || newString === undefined)
      return fail("`path`, `old_string` and `new_string` are required.");
    if (oldString === "") return fail("`old_string` must not be empty; use write_file to create.");
    if (oldString === newString) return fail("`old_string` and `new_string` are identical.");
    try {
      const target = resolveToolPath(context.cwd, path);
      const text = await NodeFSP.readFile(target, "utf8");
      const occurrences = text.split(oldString).length - 1;
      if (occurrences === 0) return fail(`\`old_string\` was not found in ${path}.`);
      if (occurrences > 1 && args.replace_all !== true)
        return fail(
          `\`old_string\` matches ${occurrences} places in ${path}; add context or set replace_all.`,
        );
      await NodeFSP.writeFile(target, text.split(oldString).join(newString), "utf8");
      return ok(`Edited ${path} (${occurrences} replacement${occurrences === 1 ? "" : "s"}).`);
    } catch (error) {
      return fail(`Cannot edit ${path}: ${(error as Error).message}`);
    }
  },
};

export const makeBuiltinTools = (platform: NodeJS.Platform): ReadonlyArray<ToolDefinition> => [
  makeBashTool(platform),
  readFileTool,
  writeFileTool,
  editFileTool,
];

export const fileChangePath = (args: Record<string, unknown>): string | undefined =>
  stringArg(args, "path");
