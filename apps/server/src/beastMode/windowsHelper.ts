// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Node process and hashing APIs are required at this boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";

export const makeWindowsHelper = (
  scriptPath: string,
  spawn: typeof NodeChildProcess.spawn = NodeChildProcess.spawn,
  idleMs = 60_000,
  timeoutMs = 20_000,
) => {
  let child: NodeChildProcess.ChildProcessWithoutNullStreams | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let pending: { resolve: (line: string) => void; reject: (error: Error) => void } | undefined;
  let queue = Promise.resolve();
  let closed = false;

  const stop = () => {
    if (idle) clearTimeout(idle);
    idle = undefined;
    const current = child;
    child = undefined;
    current?.kill();
    pending?.reject(new Error("Desktop helper stopped"));
    pending = undefined;
  };

  const start = () => {
    const current = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      { stdio: "pipe", windowsHide: true },
    );
    child = current;
    current.stderr.resume();
    const lines = NodeReadline.createInterface({ input: current.stdout });
    lines.on("line", (line) => {
      if (child !== current || !pending) return;
      const request = pending;
      pending = undefined;
      request.resolve(line);
    });
    const failed = () => {
      lines.close();
      if (child === current) stop();
    };
    current.on("error", failed);
    current.on("exit", failed);
    current.stdin.on("error", failed);
    return current;
  };

  const call = (op: string, args: Readonly<Record<string, unknown>>, signal?: AbortSignal) => {
    const result = queue.then(async () => {
      if (closed || signal?.aborted) throw new Error("Desktop helper closed or interrupted");
      if (idle) clearTimeout(idle);
      idle = undefined;
      const current = child ?? start();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const abort = () => {
        if (child === current) stop();
      };
      signal?.addEventListener("abort", abort, { once: true });
      try {
        return await new Promise<string>((resolve, reject) => {
          pending = { resolve, reject };
          timer = setTimeout(() => stop(), timeoutMs);
          current.stdin.write(`${JSON.stringify({ op, args })}\n`, (error) => {
            if (error && child === current) stop();
          });
        });
      } finally {
        signal?.removeEventListener("abort", abort);
        if (timer) clearTimeout(timer);
        if (child === current) idle = setTimeout(stop, idleMs);
      }
    });
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  return {
    call,
    close: () => {
      closed = true;
      stop();
    },
  };
};
