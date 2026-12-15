import * as Schema from "effect/Schema";

import { ControlApi, ControlEmail, ControlPassword } from "./control.ts";
import { VaultDeleteInput, VaultEntry, VaultSetInput } from "./vault.ts";

export const ACCOUNT_PATH = "/api/account";
export const DESKTOP_UPDATE_ACCESS_PATH = "/api/desktop/update-access";
/** The desktop shell's global kill switch for Beast Mode: it works signed out and unfocused. */
export const DESKTOP_BEAST_MODE_STOP_PATH = "/api/desktop/beast-mode/stop";
/** A one-time sign-in link for the shell's "Open in Browser" tray item. */
export const DESKTOP_BROWSER_PAIRING_PATH = "/api/desktop/browser-pairing";
/**
 * Ungated, like the descriptor: a paired device needs this to tell a host that
 * refused its socket from an unreachable one. Current hosts always answer
 * `required: false` (sign-in is optional); older hosts answered `required: true`
 * while signed out, and clients still honor that so they can point at its sign-in.
 */
export const ACCOUNT_SIGN_IN_PATH = "/.well-known/ocean/account-sign-in";

export const AccountSignInState = Schema.Struct({
  required: Schema.Boolean,
});
export type AccountSignInState = typeof AccountSignInState.Type;

const credentials = { email: ControlEmail, password: ControlPassword };

export const AccountAction = Schema.Union([
  Schema.TaggedStruct("status", {}),
  Schema.TaggedStruct("heartbeat", { device: ControlApi.heartbeat.input }),
  Schema.TaggedStruct("signup", credentials),
  Schema.TaggedStruct("login", credentials),
  Schema.TaggedStruct("verify", { ...ControlApi.verify.input.fields, password: ControlPassword }),
  Schema.TaggedStruct("forgotPassword", ControlApi.forgotPassword.input.fields),
  Schema.TaggedStruct("resetPassword", {
    ...ControlApi.verify.input.fields,
    newPassword: ControlPassword,
  }),
  Schema.TaggedStruct("logout", {}),
  Schema.TaggedStruct("changePassword", {
    currentPassword: ControlPassword,
    newPassword: ControlPassword,
  }),
  Schema.TaggedStruct("setAddress", { address: Schema.String.check(Schema.isMaxLength(2048)) }),
  Schema.TaggedStruct("devices", {}),
  Schema.TaggedStruct("vaultList", {}),
  Schema.TaggedStruct("vaultSet", {
    name: VaultSetInput.fields.name,
    value: VaultSetInput.fields.value,
  }),
  Schema.TaggedStruct("vaultRemove", { name: VaultDeleteInput.fields.name }),
]);
export type AccountAction = typeof AccountAction.Type;

export const AccountProfile = ControlApi.me.output;
export type AccountProfile = typeof AccountProfile.Type;

export const AccountResult = Schema.Union([
  Schema.TaggedStruct("status", {
    profile: Schema.NullOr(AccountProfile),
    address: Schema.String,
    appVersion: Schema.String,
    canManage: Schema.Boolean,
    geminiLiveAvailable: Schema.Boolean,
    sessionPersistenceAvailable: Schema.optionalKey(Schema.Boolean),
    /** This host's entry in the account's device list, so the list can mark it. */
    deviceId: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
  }),
  Schema.TaggedStruct("challenge", ControlApi.signup.output.fields),
  Schema.TaggedStruct("devices", { devices: ControlApi.devices.output }),
  Schema.TaggedStruct("vault", { entries: Schema.Array(VaultEntry) }),
  Schema.TaggedStruct("done", {}),
]);
export type AccountResult = typeof AccountResult.Type;

export class AccountError extends Schema.TaggedError<AccountError>()("AccountError", {
  code: Schema.Literals([
    "bad_request",
    "unauthorized",
    "forbidden",
    "conflict",
    "vault_conflict",
    "rate_limited",
    "unavailable",
    "vault_locked",
    "invalid_address",
    "too_large",
  ]),
}) {}
