// @effect-diagnostics-next-line nodeBuiltinImport:off -- Windows DPAPI runs under the current user.
import * as NodeChildProcess from "node:child_process";
import * as Effect from "effect/Effect";
import { AccountError } from "@ocean/contracts/account";

export const protectSession = (
  platform: string,
  bytes: Uint8Array,
  operation: "Protect" | "Unprotect",
) =>
  platform === "win32"
    ? Effect.tryPromise({
        try: (signal) =>
          new Promise<Uint8Array>((resolve, reject) => {
            const script = `Add-Type -AssemblyName System.Security; $data = [Convert]::FromBase64String([Console]::In.ReadToEnd()); [Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${operation}($data, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)))`;
            const child = NodeChildProcess.spawn(
              "powershell.exe",
              ["-NoProfile", "-NonInteractive", "-Command", script],
              {
                windowsHide: true,
                signal,
                stdio: ["pipe", "pipe", "ignore"],
              },
            );
            let output = "";
            child.stdout.setEncoding("utf8");
            child.stdout.on("data", (chunk: string) => {
              output += chunk;
            });
            child.on("error", reject);
            child.stdin.on("error", reject);
            child.on("close", (code) => {
              if (code !== 0 || output.length === 0)
                reject(new AccountError({ code: "unavailable" }));
              else resolve(Buffer.from(output, "base64"));
            });
            child.stdin.end(Buffer.from(bytes).toString("base64"));
          }),
        catch: () => new AccountError({ code: "unavailable" }),
      }).pipe(Effect.timeout("10 seconds"))
    : Effect.succeed(bytes);
