import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import nodemailer from "nodemailer";
import type { ControlConfig } from "./config.ts";

interface CodeMail {
  readonly id: string;
  readonly email: string;
  readonly purpose: "signup" | "reset";
  readonly code: string;
  readonly expiresAt: number;
}

export class Mail extends Context.Service<
  Mail,
  {
    readonly sendCode: (message: CodeMail) => Effect.Effect<void>;
    readonly removeUser: (email: string) => void;
    readonly outbox: () => ReadonlyArray<CodeMail>;
    readonly status: () => string;
  }
>()("@ocean/control/Mail") {}

export const layer = (smtp: ControlConfig["smtp"]) =>
  Layer.effect(
    Mail,
    Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      const secure = smtp?.url.protocol === "smtps:";
      const transport =
        smtp &&
        nodemailer.createTransport({
          host: smtp.url.hostname,
          port: smtp.url.port ? Number(smtp.url.port) : secure ? 465 : 587,
          secure,
          requireTLS: !secure,
          ...(smtp.url.username
            ? {
                auth: {
                  user: decodeURIComponent(smtp.url.username),
                  pass: decodeURIComponent(smtp.url.password),
                },
              }
            : {}),
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 20_000,
          disableFileAccess: true,
          disableUrlAccess: true,
        });
      let outbox: CodeMail[] = [];
      let status = transport ? "SMTP configured" : "Development outbox";
      const queue = yield* Queue.dropping<CodeMail>(100);
      if (smtp && transport) {
        const deliver = Effect.fn("Mail.deliver")(function* () {
          const message = yield* Queue.take(queue);
          if (message.expiresAt <= clock.currentTimeMillisUnsafe()) return;
          const delivered = yield* Effect.promise(() =>
            transport
              .sendMail({
                from: smtp.from,
                to: [{ name: "", address: message.email }],
                subject:
                  message.purpose === "signup"
                    ? "Verify your Ocean account"
                    : "Reset your Ocean password",
                text:
                  message.purpose === "signup"
                    ? "Your Ocean verification code is " +
                      message.code +
                      ". It expires in 15 minutes."
                    : "Your Ocean password reset code is " +
                      message.code +
                      ". It expires in 15 minutes. Resetting the password erases your synced Vault.",
              })
              .then(
                (result) => result.accepted.length > 0,
                () => false,
              ),
          );
          status = delivered ? "SMTP last message accepted" : "SMTP last delivery failed";
          if (!delivered) yield* Effect.logWarning("Ocean Control SMTP delivery failed.");
        });
        yield* deliver().pipe(Effect.forever, Effect.forkScoped);
      }
      const sendCode = Effect.fn("Mail.sendCode")(function* (message: CodeMail) {
        if (!transport) {
          outbox = [
            message,
            ...outbox.filter((entry) => entry.expiresAt > clock.currentTimeMillisUnsafe()),
          ].slice(0, 100);
          yield* Effect.logInfo(
            "Ocean Control dev mail " +
              message.purpose +
              " " +
              message.email +
              " code " +
              message.code,
          );
          return;
        }
        if (!(yield* Queue.offer(queue, message))) {
          status = "SMTP delivery queue is full";
          yield* Effect.logWarning("Ocean Control SMTP queue is full.");
        }
      });
      return Mail.of({
        sendCode,
        status: () => status,
        removeUser: (email) => {
          outbox = outbox.filter((entry) => entry.email !== email);
        },
        outbox: () => outbox.filter((entry) => entry.expiresAt > clock.currentTimeMillisUnsafe()),
      });
    }),
  );
