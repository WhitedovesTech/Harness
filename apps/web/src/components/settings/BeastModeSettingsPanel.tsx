import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@ocean/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { beastModeEnvironment } from "../../state/beastMode";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  BEAST_MODE_KILL_HOTKEY,
  describeAuditEntry,
  intentLabel,
  resultBadgeVariant,
  resultLabel,
} from "../beastMode/beastMode.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const AUDIT_ROWS = 25;

function timeLabel(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? at
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" }).format(date);
}

function EnableControl({
  environmentId,
  supported,
}: {
  readonly environmentId: EnvironmentId;
  readonly supported: boolean;
}) {
  const gt = useGT();
  const canEnable = useAtomValue(beastModeEnvironment.enable.permissionAtom(environmentId));
  const enable = useAtomCommand(beastModeEnvironment.enable, { reportFailure: false });
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-wrap items-center justify-end gap-3">
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={understood}
          disabled={!supported || canEnable !== true}
          onCheckedChange={(checked) => setUnderstood(checked === true)}
        />
        <span>
          <T>I understand an agent can control this computer</T>
        </span>
      </label>
      <Button
        size="sm"
        variant="destructive"
        disabled={!understood || busy || !supported || canEnable !== true}
        onClick={async () => {
          setBusy(true);
          const result = await enable({ environmentId, input: { acknowledged: true } });
          setBusy(false);
          setUnderstood(false);
          if (result._tag !== "Success") {
            toastManager.add({
              type: "error",
              title: gt("Could not turn on Beast Mode"),
              description: gt("Check that this connection can change settings, then try again."),
            });
          }
        }}
      >
        <T>Enable Beast Mode</T>
      </Button>
    </div>
  );
}

function AllowedAppsEditor({
  environmentId,
  allowedApps,
}: {
  readonly environmentId: EnvironmentId;
  readonly allowedApps: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const canWrite = useAtomValue(
    beastModeEnvironment.updateAllowedApps.permissionAtom(environmentId),
  );
  const update = useAtomCommand(beastModeEnvironment.updateAllowedApps, { reportFailure: false });
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const save = async (next: ReadonlyArray<string>) => {
    setBusy(true);
    const result = await update({
      environmentId,
      input: { patch: { beastMode: { allowedApps: [...next] } } },
    });
    setBusy(false);
    if (result._tag !== "Success") {
      toastManager.add({ type: "error", title: gt("Could not save allowed apps") });
      return false;
    }
    return true;
  };
  const add = async () => {
    const name = draft.trim();
    if (name === "" || allowedApps.some((app) => app.toLowerCase() === name.toLowerCase())) {
      setDraft("");
      return;
    }
    if (await save([...allowedApps, name])) setDraft("");
  };
  const disabled = busy || canWrite !== true;

  return (
    <>
      {allowedApps.map((app) => (
        <SettingsRow
          key={app}
          title={<span className="wrap-anywhere">{app}</span>}
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => void save(allowedApps.filter((other) => other !== app))}
            >
              <T>Remove</T>
            </Button>
          }
        />
      ))}
      <SettingsRow
        title={<T>Add an app</T>}
        description={
          allowedApps.length === 0 ? (
            <T>The list is empty, so an agent can use any app. Add one to limit it.</T>
          ) : (
            <T>Agents can launch and type into only the apps above.</T>
          )
        }
        control={
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void add();
            }}
          >
            <Input
              size="sm"
              className="w-56"
              value={draft}
              disabled={disabled}
              placeholder={gt("App name or path, like notepad")}
              aria-label={gt("App name or path")}
              onChange={(event) => setDraft(event.target.value)}
            />
            <Button size="sm" type="submit" disabled={disabled || draft.trim() === ""}>
              <T>Add</T>
            </Button>
          </form>
        }
      />
    </>
  );
}

function AuditList({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const audit = useEnvironmentQuery(
    beastModeEnvironment.audit({ environmentId, input: { limit: AUDIT_ROWS } }),
  );
  if (audit.data === null) {
    return audit.error === null ? (
      <div className="grid gap-3 px-4 py-3">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-8 w-full" />
      </div>
    ) : (
      <SettingsRow
        title={<T>Could not load recent activity</T>}
        description={audit.error}
        control={
          <Button size="sm" variant="outline" onClick={audit.refresh}>
            <T>Retry</T>
          </Button>
        }
      />
    );
  }
  if (audit.data.entries.length === 0) {
    return (
      <SettingsRow
        title={<T>Nothing yet</T>}
        description={<T>Actions an agent takes appear here.</T>}
      />
    );
  }
  return audit.data.entries.map((entry) => (
    <SettingsRow
      key={entry.id}
      title={
        <span className="inline-flex max-w-full flex-wrap items-center gap-2">
          <span className="wrap-anywhere">{describeAuditEntry(entry, m)}</span>
          <Badge variant={resultBadgeVariant(entry.result)} size="sm">
            {resultLabel(entry.result, m)}
          </Badge>
        </span>
      }
      description={
        <span className="block">
          {timeLabel(entry.at)}
          {entry.intent === undefined ? null : ` · ${intentLabel(entry.intent, m)}`}
        </span>
      }
    />
  ));
}

function BeastModeEnvironmentSections({
  environmentId,
  environmentLabel,
  showLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly showLabel: boolean;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const live = useEnvironmentQuery(beastModeEnvironment.live({ environmentId, input: {} }));
  const canStop = useAtomValue(beastModeEnvironment.stop.permissionAtom(environmentId));
  const stop = useAtomCommand(beastModeEnvironment.stop, { reportFailure: false });
  const state = live.data;
  const title = showLabel
    ? gt("Beast Mode on {environment}", { environment: environmentLabel })
    : gt("Beast Mode");

  if (state === null) {
    return (
      <SettingsSection title={title}>
        {live.error === null ? (
          <div className="grid gap-3 px-4 py-3">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : (
          <SettingsRow
            title={<T>Beast Mode is not available here</T>}
            description={
              <T>This computer's Ocean is too old for Beast Mode, or you cannot view it.</T>
            }
          />
        )}
      </SettingsSection>
    );
  }

  return (
    <>
      <SettingsSection id={searchableSetting("beast-mode").id} title={title}>
        <SettingsRow
          title={<T>What it allows</T>}
          description={
            <T>
              While Beast Mode is on, an agent can see your screen, move the mouse, click, type and
              press keys, and launch apps, as if you were at the keyboard.
            </T>
          }
        />
        <SettingsRow
          title={<T>What always asks first</T>}
          description={
            <T>
              Deleting, paying, sending, changing system settings and running as administrator wait
              for your approval every time. The prompt shows on every connected device and declines
              itself after 5 minutes.
            </T>
          }
        />
        <SettingsRow
          title={<T>Audit log</T>}
          description={
            <span className="block space-y-1">
              <span className="block">
                <T>
                  Every action is recorded, including ones you declined. Typed text is never
                  recorded, only how many characters.
                </T>
              </span>
              <span className="block wrap-anywhere">
                <T>
                  The log is the file <Var>{state.auditLogPath}</Var> on the computer running Ocean.
                </T>
              </span>
            </span>
          }
        />
        <SettingsRow
          title={<T>How to stop it</T>}
          description={
            <T>
              Press Stop in the red bar at the top of Ocean, or press{" "}
              <Var>{BEAST_MODE_KILL_HOTKEY}</Var> from anywhere in the desktop app. Stopping cancels
              whatever the agent is doing. Beast Mode also turns itself off every time Ocean
              restarts.
            </T>
          }
        />
        {state.supported ? null : (
          <SettingsRow
            title={<T>Not supported here</T>}
            description={gt("Beast Mode cannot control {platform}.", { platform: state.platform })}
          />
        )}
        {state.enabled ? (
          <SettingsRow
            title={
              <span className="inline-flex items-center gap-2">
                <T>Beast Mode is on</T>
                <Badge variant="destructive" size="sm">
                  <T>On</T>
                </Badge>
              </span>
            }
            description={
              state.enabledAt === null
                ? null
                : gt("Since {time}", { time: timeLabel(state.enabledAt) })
            }
            control={
              <Button
                size="sm"
                variant="destructive-outline"
                disabled={canStop !== true}
                onClick={() => void stop({ environmentId, input: {} })}
              >
                <T>Stop Beast Mode</T>
              </Button>
            }
          />
        ) : (
          <SettingsRow
            title={<T>Turn on Beast Mode</T>}
            description={<T>It stays off until you do this, and after every restart.</T>}
            control={<EnableControl environmentId={environmentId} supported={state.supported} />}
          />
        )}
      </SettingsSection>
      <SettingsSection
        id={searchableSetting("beast-mode-allowed-apps").id}
        title={gt("Allowed apps")}
      >
        <AllowedAppsEditor environmentId={environmentId} allowedApps={state.allowedApps} />
      </SettingsSection>
      <SettingsSection
        id={searchableSetting("beast-mode-activity").id}
        title={gt("Recent activity")}
      >
        <AuditList environmentId={environmentId} />
      </SettingsSection>
    </>
  );
}

export function BeastModeSettingsPanel() {
  const gt = useGT();
  const { connectedEnvironments } = useSettingsScope();
  return (
    <SettingsPageContainer>
      {connectedEnvironments.length === 0 ? (
        <SettingsSection title={gt("Beast Mode")}>
          <SettingsRow
            title={<T>No environment connected</T>}
            description={<T>Connect to a computer to see its Beast Mode.</T>}
          />
        </SettingsSection>
      ) : (
        connectedEnvironments.map((environment) => (
          <BeastModeEnvironmentSections
            key={environment.environmentId}
            environmentId={environment.environmentId}
            environmentLabel={environment.label}
            showLabel={connectedEnvironments.length > 1}
          />
        ))
      )}
    </SettingsPageContainer>
  );
}
