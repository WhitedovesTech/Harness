import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const VAULT_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export const VAULT_MAX_ENTRIES_PER_PROJECT = 100;
const VAULT_MAX_VALUE_LENGTH = 32_768;

/** What a user and an agent call a secret; unique within one project. */
export const VaultSecretName = Schema.String.check(Schema.isPattern(VAULT_NAME_PATTERN)).annotate({
  description: "Vault secret name: a letter, then letters, digits, `_` or `-`; at most 64.",
});
export type VaultSecretName = typeof VaultSecretName.Type;

/** Never carries the value: values only ever travel from a client to the server. */
export const VaultEntry = Schema.Struct({
  name: VaultSecretName,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type VaultEntry = typeof VaultEntry.Type;

export const VaultListInput = Schema.Struct({ projectId: ProjectId });
export type VaultListInput = typeof VaultListInput.Type;
export const VaultListResult = Schema.Struct({ entries: Schema.Array(VaultEntry) });
export type VaultListResult = typeof VaultListResult.Type;

/** Creates the secret, or replaces the value of the one with this name. */
export const VaultSetInput = Schema.Struct({
  projectId: ProjectId,
  name: VaultSecretName,
  value: TrimmedNonEmptyString.check(Schema.isMaxLength(VAULT_MAX_VALUE_LENGTH)),
});
export type VaultSetInput = typeof VaultSetInput.Type;

export const VaultRenameInput = Schema.Struct({
  projectId: ProjectId,
  name: VaultSecretName,
  newName: VaultSecretName,
});
export type VaultRenameInput = typeof VaultRenameInput.Type;

export const VaultDeleteInput = Schema.Struct({ projectId: ProjectId, name: VaultSecretName });
export type VaultDeleteInput = typeof VaultDeleteInput.Type;

const VAULT_FAILURE_MESSAGES = {
  project_not_found: "That project no longer exists.",
  not_found: "No vault secret has that name.",
  already_exists: "A vault secret with that name already exists.",
  too_many: `A project's vault holds at most ${VAULT_MAX_ENTRIES_PER_PROJECT} secrets.`,
  store_failed: "Could not read or update the vault.",
} as const;

export const VaultFailureReason = Schema.Literals(
  Object.keys(VAULT_FAILURE_MESSAGES) as Array<keyof typeof VAULT_FAILURE_MESSAGES>,
);
export type VaultFailureReason = typeof VaultFailureReason.Type;

export class VaultError extends Schema.TaggedError<VaultError>()("VaultError", {
  reason: VaultFailureReason,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return VAULT_FAILURE_MESSAGES[this.reason];
  }
}
