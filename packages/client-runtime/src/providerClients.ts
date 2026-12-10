import { msg } from "gt-i18n";
import {
  AntigravitySettings,
  ClaudeSettings,
  CodexSettings,
  DeepSeekSettings,
  isProviderDriverKind,
  ProviderDriverKind,
} from "@ocean/contracts";
import { acpRegistryClient } from "@ocean/provider-acp-registry/client";
import { makeProviderClientRegistry, type ProviderIcon } from "@ocean/provider-core/client";
import { modelShortName } from "@ocean/provider-core/modelShortName";
import { cursorClient } from "@ocean/provider-cursor/client";
import { fxClient } from "@ocean/provider-fx/client";
import { grokClient } from "@ocean/provider-grok/client";
import { kiroClient } from "@ocean/provider-kiro/client";
import { apiClient } from "@ocean/provider-api/client";
import { museClient } from "@ocean/provider-muse/client";
import { openCodeClient } from "@ocean/provider-opencode/client";
import { piClient } from "@ocean/provider-pi/client";

// OpenRouter's Ink and Cloud glyphs from https://openrouter.ai/brand.
export const openRouterIcon: ProviderIcon = {
  viewBox: "0 0 1024 730",
  fill: { light: "#03080A", dark: "#FCFCFE" },
  paths: [
    {
      d: "M795.893 0C915.776 0 1012.95 97.9963 1012.95 218.88C1012.95 339.764 915.776 437.76 795.893 437.76L1011.2 654.869C1038.55 682.447 1019.18 729.6 980.504 729.6H361.77C161.97 729.6 0 566.273 0 364.8C0 163.327 161.97 0 361.77 0L795.893 0ZM361.77 145.92C241.89 145.92 144.708 243.916 144.708 364.8C144.708 485.684 241.89 583.68 361.77 583.68C481.649 583.68 578.831 485.684 578.831 364.8C578.831 243.916 481.649 145.92 361.77 145.92Z",
    },
  ],
};

export const geminiIcon: ProviderIcon = {
  viewBox: "0 0 24 24",
  fill: { light: "#4285F4", dark: "#8AB4F8" },
  paths: [
    {
      d: "M12 1C12 7.075 16.925 12 23 12C16.925 12 12 16.925 12 23C12 16.925 7.075 12 1 12C7.075 12 12 7.075 12 1Z",
    },
  ],
};

const deepSeekIcon: ProviderIcon = {
  viewBox: "0 0 24 24",
  fill: { light: "#4D6BFE", dark: "#6B8AFF" },
  paths: [
    {
      d: "M21.95 7.82c-.43-.28-.96.08-1.38.47-.48.44-.83.99-1.08 1.54-.21-.59-.61-1.35-1.38-1.89-.65-.45-1.39-.58-1.84-.29-.39.25-.22.84.18 1.24.47.47.82 1.09.94 1.76-.86.44-1.89.58-2.92.34-1.45-.34-2.54-1.46-3.98-1.91-1.91-.59-4.18-.24-5.94 1.07-1.69 1.25-2.76 3.24-2.53 5.29.27 2.41 2.09 4.44 4.71 5.14 2.71.72 5.95.36 8.39-1.09 1.98-1.18 3.31-2.99 4.02-4.96.46-1.28.69-2.62 1.27-3.79.55-1.12 1.44-1.76 1.85-2.16.29-.28.12-.52-.31-.76ZM9.25 15.1a1.05 1.05 0 1 1 0-2.1 1.05 1.05 0 0 1 0 2.1Z",
    },
  ],
};

export const providerClients = makeProviderClientRegistry([
  {
    driverKind: ProviderDriverKind.make("codex"),
    label: "Codex",
    modelFamilies: ["GPT-", "GPT "],
    acpRegistryAgentIds: ["codex-acp"],
    settingsSchema: CodexSettings,
  },
  {
    driverKind: ProviderDriverKind.make("claudeAgent"),
    label: "Claude",
    modelFamilies: ["Claude "],
    acpRegistryAgentIds: ["claude-acp"],
    settingsSchema: ClaudeSettings,
  },
  cursorClient,
  grokClient,
  fxClient,
  openCodeClient,
  {
    driverKind: ProviderDriverKind.make("antigravity"),
    label: "Antigravity",
    modelFamilies: ["Gemini "],
    acpRegistryAgentIds: ["antigravity-acp"],
    settingsSchema: AntigravitySettings,
  },
  kiroClient,
  {
    driverKind: ProviderDriverKind.make("deepseek"),
    label: "DeepSeek",
    featured: false,
    modelFamilies: ["DeepSeek-", "DeepSeek "],
    acpRegistryAgentIds: ["deepseek", "dsh"],
    icon: deepSeekIcon,
    settingsSchema: DeepSeekSettings,
    environmentFields: [
      {
        name: "DEEPSEEK_API_KEY",
        label: msg("DeepSeek API key"),
        description: msg(
          "Optional. Authenticates DeepSeek Harness (dsh) without interactive sign-in.",
        ),
        placeholder: "sk-...",
        sensitive: true,
      },
    ],
  },
  museClient,
  piClient,
  apiClient,
  acpRegistryClient,
]);

export function getProviderClient(driver: string | null | undefined) {
  return isProviderDriverKind(driver) ? providerClients.get(driver) : undefined;
}

export function resolveModelShortName(
  model: { readonly name: string; readonly shortName?: string | undefined },
  driverKind: ProviderDriverKind | null | undefined,
): string | undefined {
  if (model.shortName) return model.shortName;
  const families = driverKind ? providerClients.get(driverKind)?.modelFamilies : undefined;
  return modelShortName(model.name, families ?? []);
}
