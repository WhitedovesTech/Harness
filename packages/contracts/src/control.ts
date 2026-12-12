import * as Schema from "effect/Schema";

export const ControlEmail = Schema.String.check(
  Schema.isMaxLength(254),
  Schema.isPattern(/^[A-Za-z0-9_+'%-]+(?:\.[A-Za-z0-9_+'%-]+)*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/),
);
export const ControlPassword = Schema.String.check(Schema.isMinLength(12), Schema.isMaxLength(256));
const ExistingPassword = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const Token = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/));
export const ControlAuthKdf = {
  algorithm: "scrypt",
  saltPrefix: "Ocean Control auth v1\0",
  n: 65_536,
  r: 8,
  p: 1,
  length: 32,
} as const;
const Id = Schema.String.check(Schema.isPattern(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/));
const Timestamp = Schema.String;
const LiveToken = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512));
const Revision = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThan(Number.MAX_SAFE_INTEGER),
);

const base64 = (minimum: number, maximum: number) =>
  Schema.String.check(
    Schema.isMinLength(minimum),
    Schema.isMaxLength(maximum),
    Schema.isPattern(
      /^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-][AQgw]|[A-Za-z0-9_-]{2}[AEIMQUYcgkosw048])?$/,
    ),
  );

export const ControlVaultWrap = Schema.Struct({
  wrappedKey: base64(80, 80),
  salt: base64(22, 43),
  kdf: Schema.Union([
    Schema.Struct({
      algorithm: Schema.Literal("scrypt"),
      n: Schema.Literals([32_768, 65_536, 131_072, 262_144]),
      r: Schema.Literal(8),
      p: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
    }),
    Schema.Struct({
      algorithm: Schema.Literal("argon2id"),
      memoryKiB: Schema.Int.check(Schema.isBetween({ minimum: 19_456, maximum: 262_144 })),
      iterations: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 6 })),
      parallelism: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
    }),
  ]),
});
export const ControlVaultRecord = Schema.Struct({
  ...ControlVaultWrap.fields,
  ciphertext: base64(22, 1_400_000),
  iv: base64(16, 16),
  version: Revision,
});
const VaultState = Schema.Struct({
  version: Revision,
  record: Schema.NullOr(ControlVaultRecord),
});

export const ControlAdminCredentials = Schema.Struct({
  email: ControlEmail,
  password: ExistingPassword,
});
// App clients send a domain-separated password prehash so the server never sees the Vault passphrase.
const AppCredentials = Schema.Struct({ email: ControlEmail, password: Token });
const Challenge = Schema.Struct({
  challengeId: Id,
  expiresAt: Timestamp,
});
const VerifyCode = Schema.Struct({
  email: ControlEmail,
  challengeId: Id,
  code: Schema.String.check(Schema.isPattern(/^[0-9]{6}$/)),
});
const Me = Schema.Struct({ id: Id, email: ControlEmail, createdAt: Timestamp });
const Session = Schema.Struct({ token: Token, expiresAt: Timestamp, user: Me });
const PasswordChange = Schema.Struct({
  currentPassword: Token,
  newPassword: Token,
  vault: Schema.Struct({
    version: Revision,
    wrap: Schema.NullOr(ControlVaultWrap),
  }),
});

export const ControlTarget = Schema.Literals([
  "windows-x86_64",
  "windows-aarch64",
  "darwin-aarch64",
  "darwin-x86_64",
  "linux-x86_64",
  "linux-aarch64",
]);
export const ControlVersion = Schema.String.check(
  Schema.isMaxLength(128),
  Schema.isPattern(
    /^(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][a-zA-Z0-9-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][a-zA-Z0-9-]*))*)?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/,
  ),
);
const UpdateParams = Schema.Struct({ target: ControlTarget, current_version: ControlVersion });
const Update = Schema.Struct({
  version: ControlVersion,
  notes: Schema.String,
  pub_date: Timestamp,
  url: Schema.String,
  signature: Schema.String,
});
const Device = Schema.Struct({
  deviceId: Schema.String.check(Schema.isMaxLength(128), Schema.isPattern(/^[A-Za-z0-9._-]+$/)),
  os: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  platform: Schema.Literals(["web", "desktop", "ios", "android"]),
  appVersion: ControlVersion,
});
const SeenDevice = Schema.Struct({ ...Device.fields, lastSeen: Timestamp });

export const ControlErrorCode = Schema.Literals([
  "bad_request",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "vault_conflict",
  "too_large",
  "rate_limited",
  "unavailable",
  "internal_error",
]);
export const ControlErrorStatus = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  vault_conflict: 409,
  too_large: 413,
  rate_limited: 429,
  unavailable: 503,
  internal_error: 500,
} as const satisfies Record<typeof ControlErrorCode.Type, number>;

const route = <
  const Method extends "GET" | "POST" | "PUT",
  const Path extends string,
  const Access extends "public" | "bearer",
  const Success extends number,
  Input extends Schema.Constraint,
  Output extends Schema.Constraint,
>(
  method: Method,
  path: Path,
  access: Access,
  success: Success,
  input: Input,
  output: Output,
) => ({
  method,
  path,
  access,
  success,
  input,
  output,
  error: Schema.Struct({ error: ControlErrorCode }),
});

export const ControlApi = {
  signup: route("POST", "/v1/auth/signup", "public", 202, AppCredentials, Challenge),
  verify: route("POST", "/v1/auth/verify", "public", 200, VerifyCode, Session),
  login: route("POST", "/v1/auth/login", "public", 200, AppCredentials, Session),
  logout: route("POST", "/v1/auth/logout", "bearer", 204, Schema.Void, Schema.Void),
  me: route("GET", "/v1/auth/me", "bearer", 200, Schema.Void, Me),
  changePassword: route(
    "POST",
    "/v1/auth/change-password",
    "bearer",
    200,
    PasswordChange,
    VaultState,
  ),
  forgotPassword: route(
    "POST",
    "/v1/auth/forgot-password",
    "public",
    202,
    Schema.Struct({ email: ControlEmail }),
    Challenge,
  ),
  resetPassword: route(
    "POST",
    "/v1/auth/reset-password",
    "public",
    204,
    Schema.Struct({ ...VerifyCode.fields, newPassword: Token }),
    Schema.Void,
  ),
  heartbeat: route("POST", "/v1/devices/heartbeat", "bearer", 204, Device, Schema.Void),
  devices: route("GET", "/v1/devices", "bearer", 200, Schema.Void, Schema.Array(SeenDevice)),
  getVault: route("GET", "/v1/vault", "bearer", 200, Schema.Void, VaultState),
  putVault: route("PUT", "/v1/vault", "bearer", 200, ControlVaultRecord, VaultState),
  getConfig: route(
    "GET",
    "/v1/config",
    "bearer",
    200,
    Schema.Void,
    Schema.Struct({ geminiLiveAvailable: Schema.Boolean }),
  ),
  // NTREA: single-use Gemini Live token minted by Control; the operator key itself is never returned.
  liveToken: route(
    "POST",
    "/v1/live-token",
    "bearer",
    200,
    Schema.Void,
    Schema.Struct({ token: LiveToken, expiresAt: Timestamp }),
  ),
  checkUpdate: {
    ...route(
      "GET",
      "/v1/updates/:target/:current_version",
      "bearer",
      200,
      UpdateParams,
      Schema.UndefinedOr(Update),
    ),
    noUpdate: 204,
  },
  downloadUpdate: route(
    "GET",
    "/v1/downloads/:id",
    "bearer",
    200,
    Schema.Struct({ id: Id }),
    Schema.Uint8Array,
  ),
} as const;
