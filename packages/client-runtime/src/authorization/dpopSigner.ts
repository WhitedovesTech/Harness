import { msg } from "gt-i18n";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as HttpMethod from "effect/http/HttpMethod";

import { markedTextEnglish, type MarkedText } from "../errors/translatable.ts";

export interface DpopProofInput {
  readonly method: HttpMethod.HttpMethod;
  readonly url: string;
  readonly accessToken?: string;
}

export class DpopKeyLoadError extends Schema.TaggedError<DpopKeyLoadError>()("DpopKeyLoadError", {
  keyStore: Schema.Literals(["expo-secure-store", "indexed-db"]),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [msg("Could not load the DPoP proof key.")];
  }
}

export class DpopProofCreationError extends Schema.TaggedError<DpopProofCreationError>()(
  "DpopProofCreationError",
  {
    method: Schema.String,
    url: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not create the DPoP proof for ${this.method} ${this.url}.`;
  }
}

/** Signs DPoP proofs with this device's key. Absent where the platform has no key. */
export class DpopSigner extends Context.Service<
  DpopSigner,
  {
    readonly thumbprint: Effect.Effect<string, DpopKeyLoadError>;
    readonly createProof: (input: DpopProofInput) => Effect.Effect<string, DpopProofCreationError>;
  }
>()("@ocean/client-runtime/authorization/dpopSigner") {}
