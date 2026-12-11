import type { EnvironmentId } from "@ocean/contracts";

export interface AccountGateEnvironmentCandidate {
  readonly environmentId: EnvironmentId;
  /** Set when an older host refused this device because it is signed out. */
  readonly connectionAccountRequired?: true;
}

/**
 * Which environment, if any, gets the blocking sign-in sheet. Only an older host
 * that refused this device for being signed out qualifies: current hosts serve
 * paired devices without a Control session, so a signed-out account alone never
 * blocks the app, and a sheet the user already continued past stays dismissed.
 */
export function selectAccountGateEnvironment<T extends AccountGateEnvironmentCandidate>(
  environments: ReadonlyArray<T>,
  dismissedEnvironmentIds: ReadonlySet<EnvironmentId>,
): T | undefined {
  return environments.find(
    (environment) =>
      environment.connectionAccountRequired === true &&
      !dismissedEnvironmentIds.has(environment.environmentId),
  );
}
