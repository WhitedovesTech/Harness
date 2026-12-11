import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@ocean/client-runtime/errors";
import { m as resolveMessage } from "~/i18n/messages";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";

import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";
import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@ocean/client-runtime/provider-instance-ids";
import { squashAtomCommandFailure } from "@ocean/client-runtime/state/runtime";
import type { ProviderClientDefinition } from "@ocean/provider-core/client";
import {
  AuthProvidersManageScope,
  type CuratedOtherAiSub,
  ProviderInstanceId,
  ProviderDriverKind,
  type EnvironmentId,
  type ProviderInstanceConfig,
  isManagedDriverAllowed,
} from "@ocean/contracts";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";

import { cn } from "../../lib/utils";
import { normalizeProviderAccentColor } from "../../providerInstances";
import { managedInstanceLocks, useManagedPolicy } from "../../state/managedPolicy";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { ChatGptConnectionButton } from "./ChatGptConnectionButton";
import { Dialog } from "../ui/dialog";
import { Badge } from "../ui/badge";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { RadioGroup } from "../ui/radio-group";
import { toastManager } from "../ui/toast";
import { providerClients } from "./providerDriverMeta";
import { ProviderAccentColorPicker } from "./ProviderAccentColorPicker";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";
import { ProviderSettingsForm, deriveProviderSettingsFields } from "./ProviderSettingsForm";
import { WizardPanel, WizardPopup, WizardHeader, WizardFooter } from "../ui/wizard";
import {
  ADD_PROVIDER_CURATED_ACP_WIZARD_STEPS,
  ADD_PROVIDER_SIGN_IN_WIZARD_STEPS,
  ADD_PROVIDER_WIZARD_STEPS,
  partitionAddableProviders,
  resolveWizardNavigation,
  type ProviderIdentityDraft,
  type WizardNavigation,
} from "./AddProviderInstanceDialog.logic";
import { AddProviderInstanceWizardSteps } from "./AddProviderInstanceWizardSteps";
import { ProviderWizardAuthenticationStep } from "./ProviderWizardAuthenticationStep";
import { AddManagedCodexAccountDialog } from "./CodexSetupSection";
import { MultipleAccountsNote } from "./MultipleAccountsNote";

const INSTANCE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
const DEFAULT_DRIVER_KIND = ProviderDriverKind.make("codex");
const DEFAULT_DRIVER_OPTION = providerClients.definitions[0]!;
const { featured: FEATURED_DRIVER_OPTIONS, otherAiSubs: OTHER_AI_SUB_OPTIONS } =
  partitionAddableProviders(providerClients.definitions);
const EMPTY_CONFIG_DRAFT: Record<string, unknown> = {};
const WIZARD_SIGN_IN_DRIVERS = new Set<string>([
  "antigravity",
  "claudeAgent",
  "codex",
  "grok",
  "kiro",
  "deepseek",
]);

function validateInstanceId(
  id: string,
  existing: ReadonlySet<string>,
  resolve: MessageResolver,
): string | null {
  if (id.length === 0) return resolve(msg("Instance ID is required."));
  if (id.length > 64) return resolve(msg("Instance ID must be 64 characters or fewer."));
  if (!INSTANCE_ID_PATTERN.test(id)) {
    return resolve(
      msg("Instance ID must start with a letter and use only letters, digits, '-', or '_'."),
    );
  }
  if (existing.has(id)) return resolve(msg("An instance named ''{id}'' already exists.", { id }));
  return null;
}

function ProviderOptionGrid({
  options,
  value,
  disabled,
  onValueChange,
  ...labelProps
}: {
  readonly options: ReadonlyArray<ProviderClientDefinition>;
  readonly value: string;
  readonly disabled: boolean;
  readonly onValueChange: (value: string) => void;
  readonly "aria-label"?: string;
  readonly "aria-labelledby"?: string;
}) {
  return (
    <RadioGroup
      {...labelProps}
      disabled={disabled}
      value={value}
      onValueChange={onValueChange}
      className="grid grid-cols-1 sm:grid-cols-2"
    >
      {options.map((option) => (
        <RadioPrimitive.Root
          key={option.driverKind}
          value={option.driverKind}
          aria-label={option.label}
          className="relative flex cursor-pointer items-center gap-3 rounded-lg bg-card px-3 py-3 text-left text-muted-foreground outline-none ring-1 ring-black/5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-checked:bg-primary/8 data-checked:text-foreground data-checked:ring-2 data-checked:ring-inset data-checked:ring-primary data-checked:hover:bg-primary/8 dark:bg-white/3 dark:ring-white/5 dark:hover:bg-white/5 dark:data-checked:bg-primary/15 dark:data-checked:ring-primary dark:data-checked:hover:bg-primary/15"
        >
          <ProviderInstanceIcon
            driverKind={option.driverKind}
            displayName={option.label}
            iconClassName="size-4"
          />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {option.label}
          </span>
          <RadioPrimitive.Indicator
            className="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"
            aria-hidden
          >
            <CheckIcon className="size-3.5 shrink-0" />
          </RadioPrimitive.Indicator>
          {option.badgeLabel ? (
            <Badge variant="warning" size="sm">
              {option.badgeLabel}
            </Badge>
          ) : null}
        </RadioPrimitive.Root>
      ))}
    </RadioGroup>
  );
}

function CuratedOtherAiSubsGrid({
  options,
  value,
  disabled,
  onValueChange,
  ...labelProps
}: {
  readonly options: ReadonlyArray<CuratedOtherAiSub>;
  readonly value: string;
  readonly disabled: boolean;
  readonly onValueChange: (value: string) => void;
  readonly "aria-label"?: string;
  readonly "aria-labelledby"?: string;
}) {
  return (
    <RadioGroup
      {...labelProps}
      disabled={disabled}
      value={value}
      onValueChange={onValueChange}
      className="grid grid-cols-1 sm:grid-cols-2"
    >
      {options.map((option) => (
        <RadioPrimitive.Root
          key={option.id}
          value={option.id}
          aria-label={option.label}
          className="relative flex cursor-pointer items-center gap-3 rounded-lg bg-card px-3 py-2.5 text-left text-muted-foreground outline-none ring-1 ring-black/5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-checked:bg-primary/8 data-checked:text-foreground data-checked:ring-2 data-checked:ring-inset data-checked:ring-primary data-checked:hover:bg-primary/8 dark:bg-white/3 dark:ring-white/5 dark:hover:bg-white/5 dark:data-checked:bg-primary/15 dark:data-checked:ring-primary dark:data-checked:hover:bg-primary/15"
        >
          <ProviderInstanceIcon
            driverKind={option.driver}
            displayName={option.label}
            acpRegistryAgentId={option.kind === "acpRegistry" ? option.registryAgentId : undefined}
            acpRegistryIconUrl={option.kind === "acpRegistry" ? option.iconUrl : undefined}
            iconClassName="size-4"
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-foreground">
              {option.label}
            </span>
            <span className="block truncate text-xs text-muted-foreground">{option.vendor}</span>
          </span>
          <RadioPrimitive.Indicator
            className="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"
            aria-hidden
          >
            <CheckIcon className="size-3.5 shrink-0" />
          </RadioPrimitive.Indicator>
        </RadioPrimitive.Root>
      ))}
    </RadioGroup>
  );
}

interface AddProviderInstanceDialogProps {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly initialDriver?: ProviderDriverKind | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (instanceId: ProviderInstanceId, driver: ProviderDriverKind) => void;
}

export function AddProviderInstanceDialog({
  open,
  environmentId,
  environmentLabel,
  initialDriver,
  onOpenChange,
  onCreated,
}: AddProviderInstanceDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const prepareAcpRegistryAgent = useAtomCommand(serverEnvironment.prepareAcpRegistryAgent, {
    reportFailure: false,
  });
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);

  const [wizardStep, setWizardStep] = useState(0);
  const [addingChatGptAccount, setAddingChatGptAccount] = useState(false);
  // Drivers the administrator's policy leaves out are not offered at all.
  const managedPolicy = useManagedPolicy(environmentId);
  const featuredDriverOptions = FEATURED_DRIVER_OPTIONS.filter((option) =>
    isManagedDriverAllowed(managedPolicy, option.driverKind),
  );
  const otherAiSubOptions = OTHER_AI_SUB_OPTIONS.filter((option) =>
    isManagedDriverAllowed(managedPolicy, option.driver),
  );
  const [selectionKey, setSelectionKey] = useState<string>(
    () =>
      featuredDriverOptions.find((option) => option.driverKind === initialDriver)?.driverKind ??
      featuredDriverOptions[0]?.driverKind ??
      otherAiSubOptions[0]?.id ??
      DEFAULT_DRIVER_KIND,
  );
  const [identityByOption, setIdentityByOption] = useState<Record<string, ProviderIdentityDraft>>(
    {},
  );
  const [showOtherAiSubs, setShowOtherAiSubs] = useState(false);
  const [configByDriver, setConfigByDriver] = useState<Record<string, Record<string, unknown>>>({});
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [createdInstanceId, setCreatedInstanceId] = useState<ProviderInstanceId | null>(null);

  // Reserve Codex/Claude default ids because they run before configuration; other unconfigured slots are
  // available.
  const existingIds = new Set([
    "codex",
    "claudeAgent",
    ...Object.keys(settings.providerInstances ?? {}),
  ]);

  const selectedCuratedSub = otherAiSubOptions.find((entry) => entry.id === selectionKey) ?? null;
  const driver = selectedCuratedSub
    ? selectedCuratedSub.driver
    : ProviderDriverKind.make(selectionKey);
  const isCuratedAcp = selectedCuratedSub?.kind === "acpRegistry";
  const driverOption = providerClients.get(driver) ?? DEFAULT_DRIVER_OPTION;
  const selectedLabel = selectedCuratedSub ? selectedCuratedSub.label : driverOption.label;
  const draftKey = selectedCuratedSub ? selectedCuratedSub.id : driver;
  const hasSignInStep = isCuratedAcp || WIZARD_SIGN_IN_DRIVERS.has(driver);
  const wizardSteps = isCuratedAcp
    ? ADD_PROVIDER_CURATED_ACP_WIZARD_STEPS
    : hasSignInStep
      ? ADD_PROVIDER_SIGN_IN_WIZARD_STEPS
      : ADD_PROVIDER_WIZARD_STEPS;
  const finalInputStep = isCuratedAcp ? 1 : 2;
  const signInStepIndex = isCuratedAcp ? 2 : 3;
  const defaultIdentity: ProviderIdentityDraft = {
    label: selectedLabel,
    accentColor: "",
    instanceIdOverride: null,
  };
  const { label, accentColor, instanceIdOverride } = identityByOption[draftKey] ?? defaultIdentity;
  const instanceId =
    instanceIdOverride ??
    deriveAvailableInstanceId(
      (candidateLabel) => {
        if (selectedCuratedSub?.kind === "acpRegistry") {
          if (!candidateLabel.trim() || candidateLabel === selectedCuratedSub.label) {
            return selectedCuratedSub.defaultInstanceId;
          }
          return deriveInstanceId(driver, candidateLabel);
        }
        if (!candidateLabel.trim() || candidateLabel === selectedLabel) {
          return driver;
        }
        return deriveInstanceId(driver, candidateLabel);
      },
      label,
      existingIds,
    );
  const driverSettingsFields = isCuratedAcp
    ? []
    : deriveProviderSettingsFields(driverOption, undefined, m);
  const instanceIdError = validateInstanceId(instanceId, existingIds, m);
  const showInstanceIdError = hasAttemptedSubmit && instanceIdError !== null;
  const identityStep = 1;
  const previewLabel = label.trim() || gt("{provider} Workspace", { provider: selectedLabel });

  const configDraft = configByDriver[driver] ?? EMPTY_CONFIG_DRAFT;
  const wizardStepSummaries = isCuratedAcp
    ? ([selectedLabel, previewLabel, null] as const)
    : hasSignInStep
      ? ([selectedLabel, previewLabel, null, null] as const)
      : ([selectedLabel, previewLabel, null] as const);

  const setConfigDraft = (config: Record<string, unknown> | undefined) => {
    setConfigByDriver((existing) => {
      const next = { ...existing };
      if (config === undefined || Object.keys(config).length === 0) {
        delete next[driver];
      } else {
        next[driver] = config;
      }
      return next;
    });
  };
  const selectOption = (value: string) => {
    setSelectionKey(value);
    setHasAttemptedSubmit(false);
  };
  const setIdentityDraft = (update: Partial<ProviderIdentityDraft>) => {
    setIdentityByOption((existing) => ({
      ...existing,
      [draftKey]: { ...(existing[draftKey] ?? defaultIdentity), ...update },
    }));
  };

  const applyWizardNavigation = (navigation: WizardNavigation) => {
    if (isSaving || createdInstanceId) return;
    if (navigation.kind === "blocked") {
      setHasAttemptedSubmit(true);
    }
    if (hasSignInStep && navigation.kind === "navigate" && navigation.step === signInStepIndex) {
      void handleSave();
      return;
    }
    setWizardStep(navigation.step);
  };

  const navigateToStep = (requestedStep: number) => {
    applyWizardNavigation(
      resolveWizardNavigation(wizardStep, requestedStep, wizardSteps.length, {
        instanceIdError,
      }),
    );
  };

  // A policy that owns this driver's launch settings also rules out ChatGPT's own runtime.
  const driverLocks = managedInstanceLocks(managedPolicy, driver, m);

  const handleSave = async () => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    if (isSaving || createdInstanceId) return;
    setHasAttemptedSubmit(true);
    if (instanceIdError !== null) return;

    const normalizedAccentColor = normalizeProviderAccentColor(accentColor);
    const brandedId = ProviderInstanceId.make(instanceId);
    setIsSaving(true);

    if (selectedCuratedSub?.kind === "acpRegistry") {
      const prepared = await prepareAcpRegistryAgent({
        environmentId,
        input: { agentId: selectedCuratedSub.registryAgentId },
      });
      if (prepared._tag === "Failure") {
        const error = squashAtomCommandFailure(prepared);
        const detail =
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt("Could not prepare {provider} from the ACP Registry.", {
                provider: selectedCuratedSub.label,
              });
        const installHint =
          serverConfig?.environment.platform.os === "windows"
            ? selectedCuratedSub.installCommand.windows
            : selectedCuratedSub.installCommand.posix;
        setIsSaving(false);
        toastManager.add({
          type: "error",
          title: gt("Could not prepare {provider}", { provider: selectedCuratedSub.label }),
          description: `${detail} (${installHint})`,
        });
        return;
      }
    }

    const config =
      selectedCuratedSub?.kind === "acpRegistry"
        ? {
            agentId: selectedCuratedSub.registryAgentId,
            distribution: "auto",
            registryIconUrl: selectedCuratedSub.iconUrl,
          }
        : driver === "codex"
          ? { ...configByDriver[driver], setupMode: "existing" }
          : (configByDriver[driver] ?? {});
    const hasConfig = Object.keys(config).length > 0;

    const nextInstance: ProviderInstanceConfig = {
      driver,
      enabled: true,
      ...(label.trim().length > 0 ? { displayName: label.trim() } : {}),
      ...(normalizedAccentColor ? { accentColor: normalizedAccentColor } : {}),
      ...(hasConfig ? { config } : {}),
    };
    const result = await persistProviderInstance({
      operation: "create",
      instanceId: brandedId,
      instance: nextInstance,
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setIsSaving(false);
      toastManager.add({
        type: "error",
        title: gt("Could not add provider instance"),
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt("The settings update failed."),
      });
      return;
    }
    onCreated?.(brandedId, driver);
    if (hasSignInStep) {
      setCreatedInstanceId(brandedId);
      setIsSaving(false);
      setWizardStep(signInStepIndex);
      return;
    }
    toastManager.add({
      type: "success",
      title: gt("Provider instance added"),
      description: gt("{provider} instance ''{instanceId}'' was added.", {
        provider: selectedLabel,
        instanceId,
      }),
    });
    onOpenChange(false);
  };

  if (addingChatGptAccount) {
    return (
      <AddManagedCodexAccountDialog
        environmentId={environmentId}
        onClose={() => onOpenChange(false)}
        onAccountCreated={(instanceId) => onCreated?.(instanceId, ProviderDriverKind.make("codex"))}
      />
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <WizardPopup size="wide">
        <WizardHeader
          title={gt("Add provider")}
          description={
            <T>
              Add an account or configure a provider on <Var>{environmentLabel}</Var>.
            </T>
          }
        >
          <AddProviderInstanceWizardSteps
            currentStep={wizardStep}
            summaries={wizardStepSummaries}
            instanceIdError={instanceIdError}
            steps={wizardSteps}
            disabled={isSaving || createdInstanceId !== null}
            onNavigation={applyWizardNavigation}
          />
        </WizardHeader>

        {createdInstanceId ? (
          <ProviderWizardAuthenticationStep
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={createdInstanceId}
            onFinish={() => onOpenChange(false)}
          />
        ) : (
          <>
            <WizardPanel>
              <div className={cn("grid gap-2", wizardStep !== 0 && "hidden")}>
                <div id="add-instance-driver-label" className="text-sm font-medium text-foreground">
                  {gt("Provider", { $context: "wizard step" })}
                </div>
                <ProviderOptionGrid
                  options={featuredDriverOptions}
                  value={selectionKey}
                  disabled={false}
                  onValueChange={selectOption}
                  aria-labelledby="add-instance-driver-label"
                />
                <MultipleAccountsNote environmentId={environmentId} driver={driver} />
              </div>

              {wizardStep === 0 && otherAiSubOptions.length > 0 ? (
                <Collapsible open={showOtherAiSubs} onOpenChange={setShowOtherAiSubs}>
                  <div className="flex pt-2">
                    <CollapsibleTrigger render={<Button variant="ghost-muted" size="xs" />}>
                      {gt("Other AI subs")}
                      <ChevronDownIcon
                        aria-hidden
                        className={cn("transition-transform", showOtherAiSubs && "rotate-180")}
                      />
                    </CollapsibleTrigger>
                  </div>
                  {/* WizardPanel already animates its height, so the fold opens without its own. */}
                  <CollapsiblePanel animate={false}>
                    <div className="space-y-4 pt-4">
                      <CuratedOtherAiSubsGrid
                        options={otherAiSubOptions}
                        value={selectionKey}
                        disabled={false}
                        onValueChange={selectOption}
                        aria-label={gt("Other AI subs")}
                      />
                    </div>
                  </CollapsiblePanel>
                </Collapsible>
              ) : null}

              <SettingsGroup
                variant="plain"
                className={cn(wizardStep !== identityStep && "hidden")}
              >
                <SettingsRow
                  title={
                    <label htmlFor="add-provider-label">
                      {gt("Label", { $context: "noun, display name" })}
                    </label>
                  }
                  description={
                    <span id="add-provider-label-description">
                      <T>Shown in the provider list.</T>
                    </span>
                  }
                  control={
                    <Input
                      id="add-provider-label"
                      aria-describedby="add-provider-label-description"
                      size="sm"
                      className="w-full @min-[32rem]/settings-row:w-56"
                      placeholder={gt("e.g. Work")}
                      value={label}
                      onChange={(event) => setIdentityDraft({ label: event.target.value })}
                    />
                  }
                />
                <SettingsRow
                  title={
                    <label htmlFor="add-provider-instance-id">
                      <T>Instance ID</T>
                    </label>
                  }
                  description={
                    <span id="add-provider-instance-id-description">
                      <T>Letters, digits, '-', or '_'.</T>
                    </span>
                  }
                  status={
                    showInstanceIdError ? (
                      <span
                        id="add-provider-instance-id-error"
                        role="alert"
                        className="text-destructive"
                      >
                        {instanceIdError}
                      </span>
                    ) : undefined
                  }
                  control={
                    <Input
                      id="add-provider-instance-id"
                      aria-describedby={
                        showInstanceIdError
                          ? "add-provider-instance-id-description add-provider-instance-id-error"
                          : "add-provider-instance-id-description"
                      }
                      size="sm"
                      className="w-full @min-[32rem]/settings-row:w-56"
                      placeholder={
                        selectedCuratedSub?.kind === "acpRegistry"
                          ? `${selectedCuratedSub.defaultInstanceId}_work`
                          : `${driver}_work`
                      }
                      value={instanceId}
                      onChange={(event) => {
                        setIdentityDraft({ instanceIdOverride: event.target.value });
                      }}
                      aria-invalid={showInstanceIdError}
                    />
                  }
                />
                <SettingsRow
                  title={gt("Accent color")}
                  description={gt("Optional marker shown in the picker.")}
                  control={
                    <ProviderAccentColorPicker
                      displayName={label || selectedLabel}
                      value={accentColor || undefined}
                      onCommit={(value) => setIdentityDraft({ accentColor: value })}
                      layout="inline"
                    />
                  }
                />
              </SettingsGroup>

              {!isCuratedAcp && driverSettingsFields.length > 0 ? (
                <SettingsGroup variant="plain" className={cn(wizardStep !== 2 && "hidden")}>
                  <ProviderSettingsForm
                    definition={driverOption}
                    value={configDraft}
                    idPrefix={`add-provider-${driver}`}
                    variant="settings"
                    onChange={setConfigDraft}
                    managed={
                      driverLocks && { keys: driverLocks.configKeys, reason: driverLocks.reason }
                    }
                    environmentId={environmentId}
                  />
                </SettingsGroup>
              ) : !isCuratedAcp && wizardStep === 2 ? (
                <div className="grid gap-2">
                  <p className="text-sm text-muted-foreground">
                    <T>This driver has no required configuration. You can add the instance now.</T>
                  </p>
                </div>
              ) : null}
            </WizardPanel>

            <WizardFooter>
              <Button
                variant={wizardStep === 0 ? "ghost-muted" : "outline"}
                size="sm"
                disabled={isSaving}
                onClick={() => {
                  if (wizardStep === 0) {
                    onOpenChange(false);
                    return;
                  }
                  setWizardStep((step) => Math.max(0, step - 1));
                }}
              >
                {wizardStep === 0 ? gt("Cancel") : gt("Back")}
              </Button>
              {wizardStep === 0 && driver === "codex" ? (
                <>
                  <Button variant="outline" size="sm" onClick={() => navigateToStep(1)}>
                    <T>Configure manually</T>
                  </Button>
                  {driverLocks?.configKeys.has("setupMode") ? null : (
                    <ChatGptConnectionButton
                      size="sm"
                      onClick={() => setAddingChatGptAccount(true)}
                    />
                  )}
                </>
              ) : wizardStep < finalInputStep ? (
                <Button size="sm" onClick={() => navigateToStep(wizardStep + 1)}>
                  <T>Next</T>
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={isSaving || !canManageProviders}
                  onClick={() => void handleSave()}
                >
                  {isSaving
                    ? isCuratedAcp
                      ? gt("Preparing...")
                      : gt("Adding...")
                    : hasSignInStep
                      ? gt("Continue to sign-in")
                      : gt("Add instance")}
                </Button>
              )}
            </WizardFooter>
          </>
        )}
      </WizardPopup>
    </Dialog>
  );
}
