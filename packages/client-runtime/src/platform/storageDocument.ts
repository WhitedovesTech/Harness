import { EnvironmentId } from "@ocean/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  type ConnectionRegistration,
  ConnectionCredential,
  ConnectionProfile,
} from "../connection/catalog.ts";
import { type ConnectionTarget, PersistedConnectionTarget } from "../connection/model.ts";
import { LEGACY_CONNECT_AUTHORIZATION } from "@ocean/contracts/legacyNames";
import * as TokenStore from "../authorization/tokenStore.ts";
import { StoredPullRequestRoutingPermission } from "../connection/pullRequestRoutingPermissions.ts";

export const StoredConnectionCredential = Schema.Struct({
  connectionId: Schema.String,
  credential: ConnectionCredential,
});
export type StoredConnectionCredential = typeof StoredConnectionCredential.Type;

export const ConnectionCatalogDocument = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  targets: Schema.Array(PersistedConnectionTarget),
  profiles: Schema.Array(ConnectionProfile),
  credentials: Schema.Array(StoredConnectionCredential),
  // Tokens of the removed relay route. Old documents still decode; nothing writes them now.
  remoteDpopTokens: Schema.Array(TokenStore.RemoteDpopAccessToken).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
  // Pull request routing grants. The field name predates the rename and stays, so older and
  // newer clients sharing this document keep reading and revoking the same grants.
  githubRoutingPermissions: Schema.optionalKey(Schema.Array(StoredPullRequestRoutingPermission)),
  disabledEnvironmentIds: Schema.Array(EnvironmentId).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
});
export type ConnectionCatalogDocument = typeof ConnectionCatalogDocument.Type;

export const EMPTY_CONNECTION_CATALOG_DOCUMENT: ConnectionCatalogDocument = Object.freeze({
  schemaVersion: 1,
  targets: [],
  profiles: [],
  credentials: [],
  remoteDpopTokens: [],
  disabledEnvironmentIds: [],
});

export function replaceCatalogValue<A>(
  values: ReadonlyArray<A>,
  key: (value: A) => string,
  next: A,
): ReadonlyArray<A> {
  const nextKey = key(next);
  return [...values.filter((value) => key(value) !== nextKey), next];
}

export function removeCatalogValue<A>(
  values: ReadonlyArray<A>,
  key: (value: A) => string,
  removedKey: string,
): ReadonlyArray<A> {
  return values.filter((value) => key(value) !== removedKey);
}

function connectionIdOf(target: ConnectionTarget): string | null {
  switch (target._tag) {
    case "PrimaryConnectionTarget":
      return null;
    case "BearerConnectionTarget":
    case "SshConnectionTarget":
      return target.connectionId;
  }
}

function routeKey(target: ConnectionTarget): string {
  return connectionIdOf(target) ?? target._tag;
}

function removeRouteMetadata(
  document: ConnectionCatalogDocument,
  removed: ReadonlyArray<ConnectionTarget>,
): ConnectionCatalogDocument {
  const connectionIds = new Set(removed.flatMap((target) => connectionIdOf(target) ?? []));
  return {
    ...document,
    profiles: document.profiles.filter((value) => !connectionIds.has(value.connectionId)),
    credentials: document.credentials.filter((value) => !connectionIds.has(value.connectionId)),
  };
}

function catalogRoutes(
  document: ConnectionCatalogDocument,
  environmentId: EnvironmentId,
): ReadonlyArray<PersistedConnectionTarget> {
  return document.targets.filter((target) => target.environmentId === environmentId);
}

/**
 * Records owned by a dropped route go with it; the environment keeps its
 * position in the catalog. An empty list leaves the environment's other records
 * in place; use `removeConnectionFromCatalog` to forget the environment.
 */
export function setRoutesInCatalog(
  document: ConnectionCatalogDocument,
  environmentId: EnvironmentId,
  routes: ReadonlyArray<PersistedConnectionTarget>,
): ConnectionCatalogDocument {
  const kept = new Set(routes.map(routeKey));
  const dropped = catalogRoutes(document, environmentId).filter(
    (target) => !kept.has(routeKey(target)),
  );
  const firstIndex = document.targets.findIndex((target) => target.environmentId === environmentId);
  const others = document.targets.filter((target) => target.environmentId !== environmentId);
  const insertAt =
    firstIndex === -1
      ? others.length
      : document.targets.slice(0, firstIndex).filter((t) => t.environmentId !== environmentId)
          .length;
  return {
    ...removeRouteMetadata(document, dropped),
    targets: [...others.slice(0, insertAt), ...routes, ...others.slice(insertAt)],
  };
}

export function registerConnectionInCatalog(
  document: ConnectionCatalogDocument,
  registration: ConnectionRegistration,
  routes: ReadonlyArray<PersistedConnectionTarget> = [registration.target],
): ConnectionCatalogDocument {
  const next = setRoutesInCatalog(document, registration.target.environmentId, routes);

  switch (registration._tag) {
    case "BearerConnectionRegistration":
    case "SshConnectionRegistration":
      return {
        ...next,
        profiles: replaceCatalogValue(
          next.profiles,
          (value) => value.connectionId,
          registration.profile,
        ),
        credentials: replaceCatalogValue(next.credentials, (value) => value.connectionId, {
          connectionId: registration.target.connectionId,
          credential: registration.credential,
        }),
      };
  }
}

export function removeConnectionFromCatalog(
  document: ConnectionCatalogDocument,
  environmentId: EnvironmentId,
): ConnectionCatalogDocument {
  const next = setRoutesInCatalog(document, environmentId, []);
  return {
    ...next,
    disabledEnvironmentIds: removeCatalogValue(
      next.disabledEnvironmentIds,
      (value) => value,
      environmentId,
    ),
    ...(next.githubRoutingPermissions === undefined
      ? {}
      : {
          githubRoutingPermissions: next.githubRoutingPermissions.filter(
            (permission) => permission.environmentId !== environmentId,
          ),
        }),
  };
}

export function setConnectionEnabledInCatalog(
  document: ConnectionCatalogDocument,
  environmentId: EnvironmentId,
  enabled: boolean,
): ConnectionCatalogDocument {
  const registered = document.targets.some((target) => target.environmentId === environmentId);
  const without = removeCatalogValue(
    document.disabledEnvironmentIds,
    (value) => value,
    environmentId,
  );
  return {
    ...document,
    disabledEnvironmentIds: registered && !enabled ? [...without, environmentId] : without,
  };
}

// Saved documents can hold entries from removed features: relay targets and bearer profiles
// paired through Ocean Connect. They are dropped on load so the rest of the document still reads.
const CURRENT_TARGET_TAGS: ReadonlySet<string> = new Set([
  "PrimaryConnectionTarget",
  "BearerConnectionTarget",
  "SshConnectionTarget",
]);

function rawConnectionId(entry: unknown): string | undefined {
  const id =
    typeof entry === "object" && entry !== null
      ? (entry as { connectionId?: unknown }).connectionId
      : undefined;
  return typeof id === "string" ? id : undefined;
}

// NOTE: A removed entry takes every target, profile and credential with the same connectionId,
// otherwise a direct target or stored token would outlive the profile that the removed route used.
function withoutRemovedEntries(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null) return raw;
  const document = raw as Record<string, unknown>;
  const isRemovedTarget = (target: unknown) =>
    !(
      typeof target === "object" &&
      target !== null &&
      CURRENT_TARGET_TAGS.has(String((target as { _tag?: unknown })._tag))
    );
  const isRemovedProfile = (profile: unknown) =>
    typeof profile === "object" &&
    profile !== null &&
    (profile as { authorization?: unknown }).authorization === LEGACY_CONNECT_AUTHORIZATION;
  const removedIds = new Set(
    [
      ...(Array.isArray(document.targets) ? document.targets.filter(isRemovedTarget) : []),
      ...(Array.isArray(document.profiles) ? document.profiles.filter(isRemovedProfile) : []),
    ].flatMap((entry) => rawConnectionId(entry) ?? []),
  );
  const keep = (entry: unknown) => {
    const id = rawConnectionId(entry);
    return id === undefined || !removedIds.has(id);
  };
  const filterList = (value: unknown, predicate: (entry: unknown) => boolean) =>
    Array.isArray(value) ? value.filter(predicate) : value;
  return {
    ...document,
    targets: filterList(document.targets, (target) => !isRemovedTarget(target) && keep(target)),
    profiles: filterList(
      document.profiles,
      (profile) => !isRemovedProfile(profile) && keep(profile),
    ),
    credentials: filterList(document.credentials, keep),
  };
}

const decodeCatalogJsonText = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeCatalogDocumentValue = Schema.decodeUnknownEffect(ConnectionCatalogDocument);

/** Decodes a saved catalog document, dropping entries from removed features rather than failing. */
export const decodeConnectionCatalogText = (text: string) =>
  decodeCatalogJsonText(text).pipe(
    Effect.flatMap((raw) => decodeCatalogDocumentValue(withoutRemovedEntries(raw))),
  );
