import {
  ClaudeSettings,
  CodexSettings,
  DeepSeekSettings,
  findCuratedOtherAiSubById,
  findCuratedOtherAiSubForInstance,
  type CuratedInstallCommands,
  type ExecutionEnvironmentPlatformOs,
  type ServerProvider,
  type ServerSettings,
} from "@ocean/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);
const decodeDeepSeekSettings = Schema.decodeUnknownOption(DeepSeekSettings);
const SAFE_SHELL_BINARY_PATTERN = /^[A-Za-z0-9_./:\\-]+$/;

function configuredBinaryPath(config: unknown, fallback: string): string {
  if (typeof config === "object" && config !== null && "binaryPath" in config) {
    const raw = (config as { readonly binaryPath?: unknown }).binaryPath;
    if (typeof raw === "string" && raw.trim().length > 0) return raw.trim();
  }
  return fallback;
}

function selectInstallCommand(
  commands: CuratedInstallCommands,
  platform: ExecutionEnvironmentPlatformOs,
): string {
  return platform === "windows" ? commands.windows : commands.posix;
}

function quoteProviderBinary(
  binaryPath: string,
  fallback: string,
  platform: ExecutionEnvironmentPlatformOs,
): string {
  if (
    SAFE_SHELL_BINARY_PATTERN.test(binaryPath) &&
    (platform === "windows" || !binaryPath.includes("\\"))
  ) {
    return binaryPath;
  }
  if (platform === "windows") return `& '${binaryPath.replaceAll("'", "''")}'`;
  if (platform === "darwin" || platform === "linux") {
    if (binaryPath.startsWith("~/") || binaryPath.startsWith("~\\")) {
      return `~/'${binaryPath.slice(2).replaceAll("'", `'"'"'`)}'`;
    }
    return `'${binaryPath.replaceAll("'", `'"'"'`)}'`;
  }
  return fallback;
}

export function getOnboardingProviderState(provider: ServerProvider | undefined) {
  if (provider === undefined) return "checking";
  if (!provider.enabled || provider.status === "disabled") return "disabled";
  if (!provider.installed && provider.status === "warning" && provider.auth.status === "unknown")
    return "checking";
  if (!provider.installed) return "install";
  if (provider.auth.status === "unauthenticated") return "signIn";
  if (provider.status === "ready") return "ready";
  if (provider.setup?.canAuthenticate === true && provider.auth.status !== "authenticated") {
    return "signIn";
  }
  return "attention";
}

// These need no Node/npm and install where provider maintenance recognizes native binaries.
const BUILTIN_INSTALL_COMMANDS = {
  claudeAgent: {
    windows: "irm https://claude.ai/install.ps1 | iex",
    posix: "curl -fsSL https://claude.ai/install.sh | bash",
  },
  codex: {
    windows: "irm https://chatgpt.com/codex/install.ps1 | iex",
    posix: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
  },
  grok: {
    windows: "npm i -g @xai-official/grok",
    posix: "npm i -g @xai-official/grok",
  },
} as const satisfies Record<string, CuratedInstallCommands>;

const BUILTIN_DOCS_URLS: Partial<Record<string, string>> = {
  claudeAgent: "https://docs.anthropic.com/en/docs/claude-code/overview",
  codex: "https://developers.openai.com/codex/cli/",
  grok: "https://docs.x.ai/",
};

export interface ProviderCliSetupInfo {
  readonly installCommand: string;
  readonly loginCommand: string;
  readonly signInHint?: string | undefined;
  readonly documentationUrl?: string | undefined;
}

export function resolveProviderCliSetup(
  provider: Pick<ServerProvider, "driver" | "instanceId" | "setup">,
  settings: ServerSettings | undefined,
  platform: ExecutionEnvironmentPlatformOs,
): ProviderCliSetupInfo | null {
  const instance = settings?.providerInstances[provider.instanceId];

  if (provider.driver === "claudeAgent") {
    const config = decodeClaudeSettings(instance?.config ?? {});
    const binaryPath = Option.isSome(config) ? config.value.binaryPath : "claude";
    return {
      installCommand: selectInstallCommand(BUILTIN_INSTALL_COMMANDS.claudeAgent, platform),
      loginCommand: `${quoteProviderBinary(binaryPath, "claude", platform)} auth login`,
      documentationUrl: provider.setup?.documentationUrl ?? BUILTIN_DOCS_URLS.claudeAgent,
    };
  }

  if (provider.driver === "codex") {
    const config = decodeCodexSettings(instance?.config ?? {});
    const binaryPath = Option.isSome(config) ? config.value.binaryPath : "codex";
    return {
      installCommand: selectInstallCommand(BUILTIN_INSTALL_COMMANDS.codex, platform),
      loginCommand: `${quoteProviderBinary(binaryPath, "codex", platform)} login`,
      documentationUrl: provider.setup?.documentationUrl ?? BUILTIN_DOCS_URLS.codex,
    };
  }

  if (provider.driver === "grok") {
    const binaryPath = configuredBinaryPath(instance?.config, "grok");
    return {
      installCommand: selectInstallCommand(BUILTIN_INSTALL_COMMANDS.grok, platform),
      loginCommand: `${quoteProviderBinary(binaryPath, "grok", platform)} login`,
      documentationUrl: provider.setup?.documentationUrl ?? BUILTIN_DOCS_URLS.grok,
    };
  }

  if (provider.driver === "kiro") {
    const curated = findCuratedOtherAiSubById("kiro");
    const binaryPath = configuredBinaryPath(instance?.config, "kiro-cli");
    return {
      installCommand: selectInstallCommand(
        curated?.installCommand ?? {
          windows: "irm https://cli.kiro.dev/install.ps1 | iex",
          posix: "curl -fsSL https://cli.kiro.dev/install | bash",
        },
        platform,
      ),
      loginCommand: `${quoteProviderBinary(binaryPath, "kiro-cli", platform)} login`,
      documentationUrl: provider.setup?.documentationUrl ?? curated?.documentationUrl,
    };
  }

  if (provider.driver === "deepseek") {
    const curated = findCuratedOtherAiSubById("deepseek");
    const config = decodeDeepSeekSettings(instance?.config ?? {});
    const binaryPath = Option.isSome(config) ? config.value.binaryPath : "dsh";
    return {
      installCommand: selectInstallCommand(
        curated?.installCommand ?? {
          windows: "npm i -g @deepseek-ai/dsh",
          posix: "npm i -g @deepseek-ai/dsh",
        },
        platform,
      ),
      loginCommand: `${quoteProviderBinary(binaryPath, "dsh", platform)} web`,
      signInHint: curated?.signInHint,
      documentationUrl: provider.setup?.documentationUrl ?? curated?.documentationUrl,
    };
  }

  const curated = findCuratedOtherAiSubForInstance(provider.driver, instance?.config);
  if (curated !== undefined) {
    return {
      installCommand: selectInstallCommand(curated.installCommand, platform),
      loginCommand: curated.signInCommand,
      signInHint: curated.signInHint,
      documentationUrl: provider.setup?.documentationUrl ?? curated.documentationUrl,
    };
  }

  return null;
}

export function resolveOnboardingProviderInstallCommand(
  driver: keyof typeof BUILTIN_INSTALL_COMMANDS,
  platform: ExecutionEnvironmentPlatformOs,
): string {
  return selectInstallCommand(BUILTIN_INSTALL_COMMANDS[driver], platform);
}

export function resolveOnboardingProviderLoginCommand(
  provider: ServerProvider,
  settings: ServerSettings,
  platform: ExecutionEnvironmentPlatformOs,
): string {
  return resolveProviderCliSetup(provider, settings, platform)?.loginCommand ?? provider.driver;
}
