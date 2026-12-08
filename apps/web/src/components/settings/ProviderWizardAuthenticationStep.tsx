import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId } from "@ocean/contracts";
import { T, useGT, useMessages } from "gt-react";

import { resolveProviderCliSetup } from "../../onboarding/providerReadiness.logic";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { WizardFooter, WizardPanel } from "../ui/wizard";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { ProviderCliSignInSection } from "./ProviderCliSignInSection";
import { ProviderSetupSection, readAntigravityAuthMethod } from "./ProviderSetupSection";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";

export function ProviderWizardAuthenticationStep({
  environmentId,
  environmentLabel,
  instanceId,
  onFinish,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly onFinish: () => void;
}) {
  const gt = useGT();
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  const query = useEnvironmentQuery(
    serverEnvironment.providerAuthState({ environmentId, input: { instanceId } }),
    useMessages(),
  );
  const auth = query.data;
  const active =
    auth?.phase === "starting" || auth?.phase === "waiting" || auth?.phase === "verifying";
  const signedIn =
    provider?.auth.status === "authenticated" ||
    (provider?.auth.status === "unknown" && auth?.phase === "succeeded");
  const isAcpRegistry = provider?.driver === "acpRegistry";
  const isDiscovering = isAcpRegistry && !signedIn && !query.error && auth?.methods === undefined;
  const canAuthenticate =
    provider?.setup?.canAuthenticate === true || (auth?.methods?.length ?? 0) > 0;
  const cliSetup =
    provider !== undefined
      ? resolveProviderCliSetup(
          provider,
          serverConfig?.settings,
          serverConfig?.environment.platform.os ?? "unknown",
        )
      : null;
  const acpNeedsCliFallback =
    isAcpRegistry && !signedIn && !isDiscovering && (auth?.methods?.length ?? 0) === 0;
  const instanceConfig = serverConfig?.settings.providerInstances[instanceId]?.config;
  const antigravityNeedsRuntime =
    provider?.driver === "antigravity" && !provider.installed && !signedIn;

  return (
    <>
      <WizardPanel className="min-h-72">
        <SettingsGroup variant="plain">
          {provider && antigravityNeedsRuntime ? (
            <ProviderSetupSection
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              instanceId={instanceId}
              provider={provider}
              authMethod={readAntigravityAuthMethod(instanceConfig)}
              enabled={provider.enabled}
              readOnly={false}
              onEnable={() => undefined}
            />
          ) : provider && (canAuthenticate || signedIn) ? (
            <ProviderAuthenticationSection
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              instanceId={instanceId}
              provider={{
                ...provider,
                setup: {
                  ...provider.setup,
                  canInstall: provider.setup?.canInstall ?? false,
                  canAuthenticate: acpNeedsCliFallback ? false : canAuthenticate,
                },
              }}
              readOnly={false}
            />
          ) : provider && cliSetup !== null && !isDiscovering ? (
            <ProviderCliSignInSection
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              provider={provider}
              readOnly={false}
            />
          ) : (
            <SettingsRow
              title={gt("Account")}
              description={
                isDiscovering
                  ? gt("Discovering sign-in methods…")
                  : (query.error ??
                    auth?.message ??
                    gt("No in-app sign-in advertised. Follow the provider's docs to finish setup."))
              }
              control={
                isDiscovering ? (
                  <Button disabled size="sm" variant="outline">
                    <T>Sign in</T>
                  </Button>
                ) : provider?.setup?.documentationUrl ? (
                  <Button
                    size="sm"
                    variant="outline"
                    render={
                      <a href={provider.setup.documentationUrl} target="_blank" rel="noreferrer" />
                    }
                  >
                    <T>Open docs</T>
                  </Button>
                ) : undefined
              }
            />
          )}
        </SettingsGroup>
      </WizardPanel>
      <WizardFooter>
        <Button
          size="sm"
          variant={signedIn ? "default" : "outline"}
          disabled={active}
          onClick={onFinish}
        >
          {signedIn ? gt("Done") : gt("Skip for now")}
        </Button>
      </WizardFooter>
    </>
  );
}
