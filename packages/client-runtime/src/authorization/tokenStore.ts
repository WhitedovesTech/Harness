import { EnvironmentId } from "@ocean/contracts";

import * as Schema from "effect/Schema";

export class RemoteDpopAccessToken extends Schema.Class<RemoteDpopAccessToken>(
  "@ocean/client-runtime/authorization/RemoteDpopAccessToken",
)({
  environmentId: EnvironmentId,
  accountId: Schema.optionalKey(Schema.String),
  label: Schema.String,
  endpoint: Schema.Unknown,
  accessToken: Schema.String,
  expiresAtEpochMs: Schema.Number,
  dpopThumbprint: Schema.String,
}) {}
