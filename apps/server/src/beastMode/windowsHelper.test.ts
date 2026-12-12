// @effect-diagnostics nodeBuiltinImport:off -- In-memory streams emulate the child process.
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";
import { describe, expect, it, vi } from "vite-plus/test";
import { makeWindowsHelper } from "./windowsHelper.ts";

const fixture = () => {
  const children: Array<
    NodeEvents.EventEmitter & {
      stdin: NodeStream.PassThrough;
      stdout: NodeStream.PassThrough;
      stderr: NodeStream.PassThrough;
      kill: ReturnType<typeof vi.fn>;
    }
  > = [];
  const requests: string[] = [];
  const signals = new NodeEvents.EventEmitter();
  const spawn = (() => {
    const child = Object.assign(new NodeEvents.EventEmitter(), {
      stdin: new NodeStream.PassThrough(),
      stdout: new NodeStream.PassThrough(),
      stderr: new NodeStream.PassThrough(),
      kill: vi.fn(),
    });
    child.stdin.on("data", (data: Buffer) => {
      requests.push(data.toString());
      signals.emit("request");
    });
    children.push(child);
    signals.emit("spawn");
    return child;
  }) as unknown as typeof NodeChildProcess.spawn;
  return { children, requests, signals, helper: makeWindowsHelper("test.ps1", spawn) };
};

describe("Windows helper", () => {
  it("serializes requests and matches replies", async () => {
    const { children, requests, signals, helper } = fixture();
    const first = helper.call("first", { x: 1 });
    const second = helper.call("second", {});
    await Promise.resolve();
    expect(requests.map((request) => JSON.parse(request))).toEqual([
      { op: "first", args: { x: 1 } },
    ]);
    const secondRequest = new Promise<void>((resolve) => signals.once("request", resolve));
    children[0]!.stdout.write('{"value":1}\n');
    expect(await first).toBe('{"value":1}');
    await secondRequest;
    expect(requests).toHaveLength(2);
    children[0]!.stdout.write('{"value":2}\n');
    expect(await second).toBe('{"value":2}');
    expect(children).toHaveLength(1);
    helper.close();
  });

  it("restarts after a crash", async () => {
    const { children, signals, helper } = fixture();
    const first = helper.call("first", {});
    await Promise.resolve();
    children[0]!.emit("exit", 1);
    await expect(first).rejects.toThrow();
    const spawned = new Promise<void>((resolve) => signals.once("spawn", resolve));
    const second = helper.call("second", {});
    await spawned;
    expect(children).toHaveLength(2);
    children[1]!.stdout.write("{}\n");
    expect(await second).toBe("{}");
    helper.close();
  });

  it("restarts after a timed out request", async () => {
    vi.useFakeTimers();
    try {
      const { children, helper } = fixture();
      const first = helper.call("first", {});
      const rejected = expect(first).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(20_000);
      await rejected;
      expect(children[0]!.kill).toHaveBeenCalledOnce();
      const second = helper.call("second", {});
      await vi.advanceTimersByTimeAsync(0);
      children[1]!.stdout.write("{}\n");
      expect(await second).toBe("{}");
      helper.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops the helper when an action is interrupted", async () => {
    const { children, helper } = fixture();
    const controller = new AbortController();
    const result = helper.call("first", {}, controller.signal);
    const rejected = expect(result).rejects.toThrow();
    await Promise.resolve();
    controller.abort();
    await rejected;
    expect(children[0]!.kill).toHaveBeenCalledOnce();
    helper.close();
  });

  it("stops after idle and on close", async () => {
    vi.useFakeTimers();
    try {
      const { children, helper } = fixture();
      const result = helper.call("first", {});
      await Promise.resolve();
      children[0]!.stdout.write("{}\n");
      await result;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(children[0]!.kill).toHaveBeenCalledOnce();
      const next = helper.call("next", {});
      await vi.advanceTimersByTimeAsync(0);
      children[1]!.stdout.write("{}\n");
      await next;
      helper.close();
      expect(children[1]!.kill).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
