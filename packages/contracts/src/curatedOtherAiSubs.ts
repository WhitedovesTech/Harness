import { officialAcpRegistryIconUrlForAgentId } from "./acpRegistry.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

const KIRO_DRIVER = ProviderDriverKind.make("kiro");
const DEEPSEEK_DRIVER = ProviderDriverKind.make("deepseek");
const ACP_REGISTRY_DRIVER = ProviderDriverKind.make("acpRegistry");

export interface CuratedInstallCommands {
  readonly windows: string;
  readonly posix: string;
}

interface CuratedOtherAiSubBase {
  readonly id: string;
  readonly driver: ProviderDriverKind;
  readonly label: string;
  readonly vendor: string;
  /** Known CLI executable names scanned on PATH and extra install directories. */
  readonly binaryNames: ReadonlyArray<string>;
  readonly installCommand: CuratedInstallCommands;
  readonly signInCommand: string;
  readonly signInHint?: string;
  readonly documentationUrl: string;
}

export interface CuratedDriverOtherAiSub extends CuratedOtherAiSubBase {
  readonly kind: "driver";
}

export interface CuratedAcpRegistryOtherAiSub extends CuratedOtherAiSubBase {
  readonly kind: "acpRegistry";
  readonly registryAgentId: string;
  readonly defaultInstanceId: ProviderInstanceId;
  readonly iconUrl: string;
  /**
   * Subset of `binaryNames` that accept the registry's ACP launch args directly,
   * so an existing local install can be wired via `commandPath` while keeping the
   * registry's args, env, and adapter behavior.
   */
  readonly acpCompatibleBinaryNames?: ReadonlyArray<string>;
}

export type CuratedOtherAiSub = CuratedDriverOtherAiSub | CuratedAcpRegistryOtherAiSub;

function acpRegistrySub(
  entry: Omit<CuratedAcpRegistryOtherAiSub, "kind" | "driver" | "iconUrl">,
): CuratedAcpRegistryOtherAiSub {
  return {
    kind: "acpRegistry",
    driver: ACP_REGISTRY_DRIVER,
    iconUrl:
      officialAcpRegistryIconUrlForAgentId(entry.registryAgentId) ??
      `https://cdn.agentclientprotocol.com/registry/v1/latest/${entry.registryAgentId}.svg`,
    ...entry,
  };
}

/**
 * Curated list of major vendor CLIs shown under "Other AI subs" in Add provider
 * and scanned during install-time discovery. Edit this single file to add, remove,
 * or reorder curated entries.
 */
export const CURATED_OTHER_AI_SUBS: ReadonlyArray<CuratedOtherAiSub> = [
  {
    kind: "driver",
    id: "kiro",
    driver: KIRO_DRIVER,
    label: "Kiro",
    vendor: "Amazon",
    binaryNames: ["kiro-cli"],
    installCommand: {
      windows: "irm https://cli.kiro.dev/install.ps1 | iex",
      posix: "curl -fsSL https://cli.kiro.dev/install | bash",
    },
    signInCommand: "kiro-cli login",
    documentationUrl: "https://kiro.dev/docs/cli/acp/",
  },
  {
    kind: "driver",
    id: "deepseek",
    driver: DEEPSEEK_DRIVER,
    label: "DeepSeek",
    vendor: "DeepSeek",
    binaryNames: ["dsh"],
    installCommand: {
      windows: "npm i -g @deepseek-ai/dsh",
      posix: "npm i -g @deepseek-ai/dsh",
    },
    signInCommand: "dsh web",
    signInHint: "Or set DEEPSEEK_API_KEY in this provider's environment settings.",
    documentationUrl: "https://api-docs.deepseek.com/",
  },
  acpRegistrySub({
    id: "devin",
    registryAgentId: "devin",
    defaultInstanceId: ProviderInstanceId.make("acpRegistry_devin"),
    label: "Devin",
    vendor: "Cognition",
    binaryNames: ["devin"],
    acpCompatibleBinaryNames: ["devin"],
    installCommand: {
      windows: "irm https://cli.devin.ai/install.ps1 | iex",
      posix: "curl -fsSL https://cli.devin.ai/install.sh | bash",
    },
    signInCommand: "devin login",
    documentationUrl: "https://docs.devin.ai/cli",
  }),
  acpRegistrySub({
    id: "qwen-code",
    registryAgentId: "qwen-code",
    defaultInstanceId: ProviderInstanceId.make("acpRegistry_qwen_code"),
    label: "Qwen Code",
    vendor: "Alibaba",
    binaryNames: ["qwen", "qwen-code"],
    acpCompatibleBinaryNames: ["qwen", "qwen-code"],
    installCommand: {
      windows: "npm i -g @qwen-code/qwen-code",
      posix: "npm i -g @qwen-code/qwen-code",
    },
    signInCommand: "qwen",
    documentationUrl: "https://qwenlm.github.io/qwen-code-docs/en/users/overview",
  }),
  acpRegistrySub({
    id: "gemini",
    registryAgentId: "gemini",
    defaultInstanceId: ProviderInstanceId.make("acpRegistry_gemini"),
    label: "Gemini CLI",
    vendor: "Google",
    binaryNames: ["gemini"],
    acpCompatibleBinaryNames: ["gemini"],
    installCommand: {
      windows: "npm i -g @google/gemini-cli",
      posix: "npm i -g @google/gemini-cli",
    },
    signInCommand: "gemini",
    documentationUrl: "https://geminicli.com",
  }),
  acpRegistrySub({
    id: "github-copilot-cli",
    registryAgentId: "github-copilot-cli",
    defaultInstanceId: ProviderInstanceId.make("acpRegistry_github_copilot"),
    label: "GitHub Copilot",
    vendor: "GitHub",
    binaryNames: ["copilot"],
    acpCompatibleBinaryNames: ["copilot"],
    installCommand: {
      windows: "npm i -g @github/copilot",
      posix: "npm i -g @github/copilot",
    },
    signInCommand: "copilot login",
    documentationUrl: "https://github.com/features/copilot/cli/",
  }),
  acpRegistrySub({
    id: "kimi-code",
    registryAgentId: "kimi-code",
    defaultInstanceId: ProviderInstanceId.make("acpRegistry_kimi_code"),
    label: "Kimi Code",
    vendor: "Moonshot",
    // Scan only Kimi Code, never the legacy `kimi` CLI.
    binaryNames: ["kimi-code"],
    acpCompatibleBinaryNames: ["kimi-code"],
    installCommand: {
      windows: "npm i -g @moonshot-ai/kimi-code",
      posix: "npm i -g @moonshot-ai/kimi-code",
    },
    signInCommand: "kimi-code login",
    documentationUrl: "https://moonshotai.github.io/kimi-code/",
  }),
  acpRegistrySub({
    id: "mistral-vibe",
    registryAgentId: "mistral-vibe",
    defaultInstanceId: ProviderInstanceId.make("acpRegistry_mistral_vibe"),
    label: "Mistral Vibe",
    vendor: "Mistral",
    binaryNames: ["vibe-acp", "vibe"],
    acpCompatibleBinaryNames: ["vibe-acp"],
    installCommand: {
      windows: "uv tool install mistral-vibe",
      posix: "curl -LsSf https://mistral.ai/vibe/install.sh | bash",
    },
    signInCommand: "vibe",
    documentationUrl: "https://mistral.ai/products/vibe",
  }),
  acpRegistrySub({
    id: "junie",
    registryAgentId: "junie",
    defaultInstanceId: ProviderInstanceId.make("acpRegistry_junie"),
    label: "Junie",
    vendor: "JetBrains",
    binaryNames: ["junie"],
    acpCompatibleBinaryNames: ["junie"],
    installCommand: {
      windows: "npm i -g @jetbrains/junie",
      posix: "curl -fsSL https://junie.jetbrains.com/install.sh | bash",
    },
    signInCommand: "junie login",
    documentationUrl: "https://junie.jetbrains.com",
  }),
  acpRegistrySub({
    id: "factory-droid",
    registryAgentId: "factory-droid",
    defaultInstanceId: ProviderInstanceId.make("acpRegistry_factory_droid"),
    label: "Factory Droid",
    vendor: "Factory",
    binaryNames: ["droid", "factory-droid"],
    acpCompatibleBinaryNames: ["droid", "factory-droid"],
    installCommand: {
      windows: "npm i -g droid",
      posix: "npm i -g droid",
    },
    signInCommand: "droid",
    documentationUrl: "https://factory.ai/product/cli",
  }),
  acpRegistrySub({
    id: "amp-acp",
    registryAgentId: "amp-acp",
    defaultInstanceId: ProviderInstanceId.make("acpRegistry_amp"),
    label: "Amp",
    vendor: "Sourcegraph",
    binaryNames: ["amp-acp", "amp"],
    acpCompatibleBinaryNames: ["amp-acp"],
    installCommand: {
      windows: "npm i -g @sourcegraph/amp",
      posix: "npm i -g @sourcegraph/amp",
    },
    signInCommand: "amp login",
    documentationUrl: "https://ampcode.com/manual",
  }),
  acpRegistrySub({
    id: "cline",
    registryAgentId: "cline",
    defaultInstanceId: ProviderInstanceId.make("acpRegistry_cline"),
    label: "Cline",
    vendor: "Cline",
    binaryNames: ["cline"],
    acpCompatibleBinaryNames: ["cline"],
    installCommand: {
      windows: "npm i -g cline",
      posix: "npm i -g cline",
    },
    signInCommand: "cline auth",
    documentationUrl: "https://cline.bot/cli",
  }),
  acpRegistrySub({
    id: "auggie",
    registryAgentId: "auggie",
    defaultInstanceId: ProviderInstanceId.make("acpRegistry_auggie"),
    label: "Auggie",
    vendor: "Augment",
    binaryNames: ["auggie"],
    acpCompatibleBinaryNames: ["auggie"],
    installCommand: {
      windows: "npm i -g @augmentcode/auggie",
      posix: "npm i -g @augmentcode/auggie",
    },
    signInCommand: "auggie login",
    documentationUrl: "https://www.augmentcode.com/",
  }),
  acpRegistrySub({
    id: "minimax-code",
    registryAgentId: "minimax-code",
    defaultInstanceId: ProviderInstanceId.make("acpRegistry_minimax_code"),
    label: "MiniMax Code",
    vendor: "MiniMax",
    binaryNames: ["minimax-code", "code-acp", "minimax"],
    acpCompatibleBinaryNames: ["minimax-code", "code-acp"],
    installCommand: {
      windows: "npm i -g @minimax-ai/code-acp",
      posix: "npm i -g @minimax-ai/code-acp",
    },
    signInCommand: "minimax-code",
    documentationUrl: "https://agent.minimax.io",
  }),
];

const CURATED_BY_ID = new Map(CURATED_OTHER_AI_SUBS.map((entry) => [entry.id, entry] as const));
const CURATED_BY_REGISTRY_AGENT_ID = new Map(
  CURATED_OTHER_AI_SUBS.filter(
    (entry): entry is CuratedAcpRegistryOtherAiSub => entry.kind === "acpRegistry",
  ).map((entry) => [entry.registryAgentId, entry] as const),
);

export function findCuratedOtherAiSubById(id: string): CuratedOtherAiSub | undefined {
  return CURATED_BY_ID.get(id);
}

export function findCuratedOtherAiSubByRegistryAgentId(
  agentId: string | null | undefined,
): CuratedAcpRegistryOtherAiSub | undefined {
  const trimmed = agentId?.trim();
  return trimmed ? CURATED_BY_REGISTRY_AGENT_ID.get(trimmed) : undefined;
}

export function findCuratedOtherAiSubForInstance(
  driver: string,
  config?: unknown,
): CuratedOtherAiSub | undefined {
  if (driver === "acpRegistry") {
    const agentId =
      typeof config === "object" &&
      config !== null &&
      "agentId" in config &&
      typeof (config as { readonly agentId?: unknown }).agentId === "string"
        ? (config as { readonly agentId: string }).agentId
        : undefined;
    return findCuratedOtherAiSubByRegistryAgentId(agentId);
  }
  return CURATED_OTHER_AI_SUBS.find((entry) => entry.kind === "driver" && entry.driver === driver);
}
