import * as Layer from "effect/Layer";

import * as Vault from "./Vault.ts";
import * as VaultRunner from "./VaultRunner.ts";

/** For layers that build the MCP tools but never call the vault tools. */
export const layerUnused = Layer.mergeAll(
  Layer.mock(Vault.Vault)({}),
  Layer.mock(VaultRunner.VaultRunner)({}),
);
