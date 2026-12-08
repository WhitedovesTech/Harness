import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@ocean/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  getOnboardingProviderState,
  resolveOnboardingProviderLoginCommand,
  resolveProviderCliSetup,
} from "./providerReadiness.logic";

const readyCodex: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "unknown" },
  checkedAt: "2026-08-23T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

describe("getOnboardingProviderState", () => {
  it("treats authenticated providers as ready only when their provider status is ready", () => {
    expect(getOnboardingProviderState({ ...readyCodex, auth: { status: "authenticated" } })).toBe(
      "ready",
    );
    expect(
      getOnboardingProviderState({
        ...readyCodex,
        auth: { status: "authenticated" },
        status: "error",
      }),
    ).toBe("attention");
    expect(
      getOnboardingProviderState({
        ...readyCodex,
        auth: { status: "authenticated" },
        status: "warning",
      }),
    ).toBe("attention");
  });

  it("offers sign-in only when the server reports an authentication failure", () => {
    expect(
      getOnboardingProviderState({
        ...readyCodex,
        status: "error",
        auth: { status: "unauthenticated" },
      }),
    ).toBe("signIn");
    expect(getOnboardingProviderState({ ...readyCodex, status: "error" })).toBe("attention");
    expect(getOnboardingProviderState({ ...readyCodex, status: "warning" })).toBe("attention");
  });

  it("does not offer installation or sign-in for disabled providers", () => {
    expect(getOnboardingProviderState({ ...readyCodex, enabled: false, installed: false })).toBe(
      "disabled",
    );
    expect(getOnboardingProviderState({ ...readyCodex, status: "disabled" })).toBe("disabled");
  });

  it("offers installation only when an enabled provider is missing", () => {
    expect(getOnboardingProviderState({ ...readyCodex, installed: false, status: "error" })).toBe(
      "install",
    );
  });

  it("offers sign-in for installed in-app-auth providers like Antigravity before authentication completes", () => {
    const antigravity: ServerProvider = {
      ...readyCodex,
      instanceId: ProviderInstanceId.make("antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
      installed: true,
      status: "warning",
      auth: { status: "unknown" },
      setup: { canInstall: true, canAuthenticate: true },
    };
    expect(getOnboardingProviderState(antigravity)).toBe("signIn");
    expect(
      getOnboardingProviderState({
        ...antigravity,
        status: "ready",
        auth: { status: "authenticated" },
      }),
    ).toBe("ready");
    expect(
      getOnboardingProviderState({
        ...antigravity,
        status: "error",
        auth: { status: "authenticated" },
      }),
    ).toBe("attention");
  });
});

describe("resolveOnboardingProviderLoginCommand", () => {
  it("uses the selected Codex account binary", () => {
    const provider = { ...readyCodex, instanceId: ProviderInstanceId.make("codex_work") };

    expect(
      resolveOnboardingProviderLoginCommand(
        provider,
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [provider.instanceId]: {
              driver: provider.driver,
              config: { binaryPath: "/opt/codex-work/bin/codex" },
            },
          },
        },
        "linux",
      ),
    ).toBe("/opt/codex-work/bin/codex login");
  });

  it("quotes a Codex path with spaces for PowerShell", () => {
    expect(
      resolveOnboardingProviderLoginCommand(
        readyCodex,
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [ProviderInstanceId.make("codex")]: {
              driver: ProviderDriverKind.make("codex"),
              config: {
                binaryPath: "C:\\Program Files\\Codex & Tools\\codex.exe",
              },
            },
          },
        },
        "windows",
      ),
    ).toBe("& 'C:\\Program Files\\Codex & Tools\\codex.exe' login");
  });

  it("quotes a Claude path with shell metacharacters on POSIX", () => {
    const provider: ServerProvider = {
      ...readyCodex,
      driver: ProviderDriverKind.make("claudeAgent"),
      instanceId: ProviderInstanceId.make("claude"),
    };

    expect(
      resolveOnboardingProviderLoginCommand(
        provider,
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [ProviderInstanceId.make("claude")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              config: {
                binaryPath: "/opt/Claude Tools/$current/claude",
              },
            },
          },
        },
        "linux",
      ),
    ).toBe("'/opt/Claude Tools/$current/claude' auth login");
  });

  it.each([
    ["~/my tools/codex", "~/'my tools/codex' login"],
    ["~\\my tools/codex", "~/'my tools/codex' login"],
    ["~/tools/codex's build", `~/'tools/codex'"'"'s build' login`],
    ["~\\tools\\codex's build", `~/'tools\\codex'"'"'s build' login`],
    ["~/tools/codex; echo unsafe", "~/'tools/codex; echo unsafe' login"],
  ])("keeps the home prefix expandable while quoting %s", (binaryPath, expectedCommand) => {
    expect(
      resolveOnboardingProviderLoginCommand(
        readyCodex,
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [ProviderInstanceId.make("codex")]: {
              driver: ProviderDriverKind.make("codex"),
              config: {
                binaryPath,
              },
            },
          },
        },
        "linux",
      ),
    ).toBe(expectedCommand);
  });

  it("uses the default command when an old server reports an unknown shell", () => {
    expect(
      resolveOnboardingProviderLoginCommand(
        readyCodex,
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [ProviderInstanceId.make("codex")]: {
              driver: ProviderDriverKind.make("codex"),
              config: {
                binaryPath: "/opt/Codex Tools/codex",
              },
            },
          },
        },
        "unknown",
      ),
    ).toBe("codex login");
  });

  it("resolves install hints and sign-in commands for Grok Build, Kiro, DeepSeek, and curated ACP subs", () => {
    const grok = resolveProviderCliSetup(
      {
        instanceId: ProviderInstanceId.make("grok"),
        driver: ProviderDriverKind.make("grok"),
      },
      DEFAULT_SERVER_SETTINGS,
      "windows",
    );
    expect(grok?.installCommand).toBe("npm i -g @xai-official/grok");
    expect(grok?.loginCommand).toBe("grok login");

    const kiro = resolveProviderCliSetup(
      {
        instanceId: ProviderInstanceId.make("kiro"),
        driver: ProviderDriverKind.make("kiro"),
      },
      DEFAULT_SERVER_SETTINGS,
      "windows",
    );
    expect(kiro?.installCommand).toBe("irm https://cli.kiro.dev/install.ps1 | iex");
    expect(kiro?.loginCommand).toBe("kiro-cli login");

    const deepseek = resolveProviderCliSetup(
      {
        instanceId: ProviderInstanceId.make("deepseek"),
        driver: ProviderDriverKind.make("deepseek"),
      },
      DEFAULT_SERVER_SETTINGS,
      "linux",
    );
    expect(deepseek?.installCommand).toBe("npm i -g @deepseek-ai/dsh");
    expect(deepseek?.loginCommand).toBe("dsh web");
    expect(deepseek?.signInHint).toContain("DEEPSEEK_API_KEY");

    const devinId = ProviderInstanceId.make("acpRegistry_devin");
    const devin = resolveProviderCliSetup(
      {
        instanceId: devinId,
        driver: ProviderDriverKind.make("acpRegistry"),
      },
      {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [devinId]: {
            driver: ProviderDriverKind.make("acpRegistry"),
            enabled: true,
            config: { agentId: "devin", distribution: "auto" },
          },
        },
      },
      "windows",
    );
    expect(devin?.installCommand).toBe("irm https://cli.devin.ai/install.ps1 | iex");
    expect(devin?.loginCommand).toBe("devin login");
    expect(devin?.documentationUrl).toBe("https://docs.devin.ai/cli");
  });
});
