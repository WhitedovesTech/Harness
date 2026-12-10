import {
  DEFAULT_SUBAGENT_LIMITS,
  MAX_SUBAGENT_LIMIT,
  MIN_SUBAGENT_LIMIT,
  type SubagentLimits,
} from "@ocean/contracts";
import { useGT } from "gt-react";

import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { type SettingsSearchItemId, useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

/** Past this many on one subscription, the provider's rate limits or terms come into play. */
const SUBSCRIPTION_WARNING_ABOVE = 5;
const NO_GROUPING: Intl.NumberFormatOptions = { useGrouping: false };

function SubagentLimitRow({
  limitKey,
  searchId,
  label,
  description,
}: {
  readonly limitKey: keyof SubagentLimits;
  readonly searchId: SettingsSearchItemId;
  readonly label: string;
  readonly description: string;
}) {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["subagents"]);
  const gt = useGT();
  const value = settings.subagents[limitKey];
  const defaultValue = DEFAULT_SUBAGENT_LIMITS[limitKey];
  const setLimit = (next: number) =>
    updateSettings({ subagents: { [limitKey]: next } as Partial<SubagentLimits> });
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting(searchId)}
      settingKeys={["subagents"]}
      description={description}
      resetAction={
        mixed || value !== defaultValue ? (
          <SettingResetButton
            ariaLabel={gt("Reset to default")}
            onClick={() => setLimit(defaultValue)}
          />
        ) : null
      }
      control={
        <div className="w-24">
          <NumberField
            value={mixed ? null : value}
            min={MIN_SUBAGENT_LIMIT}
            max={MAX_SUBAGENT_LIMIT}
            format={NO_GROUPING}
            size="sm"
            onValueCommitted={(next) => {
              if (next === null || !Number.isInteger(next) || (!mixed && next === value)) return;
              setLimit(next);
            }}
          >
            <NumberFieldGroup>
              <NumberFieldInput
                aria-label={label}
                placeholder={mixed ? gt("Mixed") : undefined}
                onKeyDown={commitNumberFieldOnEnter}
              />
            </NumberFieldGroup>
          </NumberField>
        </div>
      }
    />
  );
}

export function SubagentsSettingsPanel() {
  const gt = useGT();
  const settings = useScopedSettings();
  const perSubscription = settings.subagents.maxPerSubscriptionAccount;
  return (
    <SettingsPageContainer>
      <SettingsSection id="subagents" title={gt("Subagents")}>
        <SubagentLimitRow
          limitKey="maxRunning"
          searchId="subagent-running-limit"
          label={gt("Max running subagents")}
          description={gt(
            "How many subagents one chat can run at once. Further delegations wait until one finishes.",
          )}
        />
      </SettingsSection>
      <FoldedSettingsSection
        id="subagents-advanced"
        title={gt("Advanced")}
        headerPlacement="outside"
      >
        <SubagentLimitRow
          limitKey="maxPerSubscriptionAccount"
          searchId="subagent-subscription-limit"
          label={gt("Subagents per subscription account")}
          description={gt(
            "How many subagents can run at once on one subscription account, across every chat.",
          )}
        />
        {perSubscription > SUBSCRIPTION_WARNING_ABOVE ? (
          <p className="px-3 pb-3 text-xs text-warning sm:px-4">
            {gt(
              "Running many agents on one subscription can hit the provider's rate limits or terms.",
            )}
          </p>
        ) : null}
        <SubagentLimitRow
          limitKey="maxPerApiProvider"
          searchId="subagent-api-limit"
          label={gt("Subagents per API provider")}
          description={gt(
            "How many subagents can run at once on one API provider, such as an API key or OpenCode.",
          )}
        />
        <SubagentLimitRow
          limitKey="maxAppWide"
          searchId="subagent-app-wide-limit"
          label={gt("Subagents across all chats")}
          description={gt("How many subagents can run at once across every chat on this server.")}
        />
      </FoldedSettingsSection>
    </SettingsPageContainer>
  );
}
