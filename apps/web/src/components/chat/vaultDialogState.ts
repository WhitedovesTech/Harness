import type { EnvironmentId, ProjectId } from "@ocean/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";

export interface VaultDialogTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
}

/**
 * Which project has the vault dialog open. The chat header and the command palette both close as
 * their command runs, so the root renders the dialog once.
 */
export const vaultDialogTargetAtom = Atom.make<VaultDialogTarget | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("vault:dialog-target"),
);

export function openVaultDialog(target: VaultDialogTarget): void {
  appAtomRegistry.set(vaultDialogTargetAtom, target);
}
