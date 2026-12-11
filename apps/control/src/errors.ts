import { ControlErrorCode } from "@ocean/contracts/control";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class ControlError extends Schema.TaggedError<
  ControlError,
  { readonly brand: unique symbol }
>()("ControlError", {
  code: ControlErrorCode,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export const isControlError = Schema.is(ControlError);

const toError = (cause: unknown) =>
  isControlError(cause) ? cause : new ControlError({ code: "internal_error", cause });

export const attempt = <A>(run: () => A) => Effect.try({ try: run, catch: toError });
export const attemptAsync = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: toError });
