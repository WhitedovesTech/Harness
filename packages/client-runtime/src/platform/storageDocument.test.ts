import { EnvironmentId } from "@ocean/contracts";
import { LEGACY_CONNECT_AUTHORIZATION } from "@ocean/contracts/legacyNames";
import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  SshConnectionProfile,
  SshConnectionRegistration,
} from "../connection/catalog.ts";
import {
  BearerConnectionTarget,
  ConnectionTransientError,
  SshConnectionTarget,
} from "../connection/model.ts";
import {
  PullRequestRoutingPermissions,
  makePullRequestRoutingPermissions,
} from "../connection/pullRequestRoutingPermissions.ts";
import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  decodeConnectionCatalogText,
  registerConnectionInCatalog,
  removeConnectionFromCatalog,
  setConnectionEnabledInCatalog,
} from "./storageDocument.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const decodeCatalogDocument = Schema.decodeUnknownSync(ConnectionCatalogDocument);

const BEARER_TARGET = new BearerConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Remote",
  connectionId: "bearer-1",
});
const BEARER_PROFILE = new BearerConnectionProfile({
  connectionId: BEARER_TARGET.connectionId,
  environmentId: ENVIRONMENT_ID,
  label: BEARER_TARGET.label,
  httpBaseUrl: "https://remote.example.test",
  wsBaseUrl: "wss://remote.example.test",
});
const BEARER_CREDENTIAL = new BearerConnectionCredential({
  token: "bearer-token",
});

describe("ConnectionCatalogDocument", () => {
  it.effect("does not enable GitHub routing when permission persistence fails", () =>
    Effect.gen(function* () {
      const entry = { target: BEARER_TARGET, profile: Option.some(BEARER_PROFILE), enabled: true };
      expect(yield* (yield* PullRequestRoutingPermissions).get(entry)).toBe("off");
      const permissions = yield* makePullRequestRoutingPermissions({
        read: Effect.succeed([]),
        write: () =>
          Effect.fail(
            new ConnectionTransientError({
              reason: "remote-unavailable",
              detail: "storage unavailable",
            }),
          ),
      });
      yield* permissions.set(entry, "read-write").pipe(Effect.flip);
      expect(yield* permissions.get(entry)).toBe("off");
    }),
  );

  it("decodes a document written before the disabled list existed", () => {
    const decoded = decodeCatalogDocument({
      schemaVersion: 1,
      targets: [],
      profiles: [],
      credentials: [],
      remoteDpopTokens: [],
    });

    expect(decoded.disabledEnvironmentIds).toEqual([]);
  });

  it("switches a saved environment off and back on without touching its records", () => {
    const registered = registerConnectionInCatalog(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
      new BearerConnectionRegistration({
        target: BEARER_TARGET,
        profile: BEARER_PROFILE,
        credential: BEARER_CREDENTIAL,
      }),
    );

    const disabled = setConnectionEnabledInCatalog(registered, ENVIRONMENT_ID, false);
    expect(disabled.disabledEnvironmentIds).toEqual([ENVIRONMENT_ID]);
    expect(disabled.targets).toEqual(registered.targets);
    expect(disabled.credentials).toEqual(registered.credentials);
    expect(
      setConnectionEnabledInCatalog(disabled, ENVIRONMENT_ID, false).disabledEnvironmentIds,
    ).toEqual([ENVIRONMENT_ID]);

    expect(
      setConnectionEnabledInCatalog(disabled, ENVIRONMENT_ID, true).disabledEnvironmentIds,
    ).toEqual([]);
    expect(
      registerConnectionInCatalog(
        disabled,
        new BearerConnectionRegistration({
          target: BEARER_TARGET,
          profile: BEARER_PROFILE,
          credential: BEARER_CREDENTIAL,
        }),
      ).disabledEnvironmentIds,
    ).toEqual([ENVIRONMENT_ID]);
    expect(removeConnectionFromCatalog(disabled, ENVIRONMENT_ID).disabledEnvironmentIds).toEqual(
      [],
    );
  });

  it("persists the normalized SSH profile and its paired token beside its target", () => {
    const target = new SshConnectionTarget({
      environmentId: ENVIRONMENT_ID,
      label: "SSH",
      connectionId: "ssh-1",
    });
    const profile = new SshConnectionProfile({
      connectionId: target.connectionId,
      environmentId: target.environmentId,
      label: target.label,
      target: {
        alias: "devbox",
        hostname: "devbox.example.test",
        username: "developer",
        port: 22,
      },
    });
    const document = registerConnectionInCatalog(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
      new SshConnectionRegistration({ target, profile, credential: BEARER_CREDENTIAL }),
    );

    expect(document.targets).toEqual([target]);
    expect(document.profiles).toEqual([profile]);
    expect(document.credentials).toEqual([
      { connectionId: target.connectionId, credential: BEARER_CREDENTIAL },
    ]);
    // Removing the route forgets its token too.
    expect(removeConnectionFromCatalog(document, ENVIRONMENT_ID).credentials).toEqual([]);
  });
});

describe("saved catalog documents from removed features", () => {
  const ENVIRONMENT = "environment-1";
  const bearerTarget = {
    _tag: "BearerConnectionTarget",
    environmentId: ENVIRONMENT,
    label: "Remote",
    connectionId: "bearer-1",
  };
  const relayTarget = {
    _tag: "RelayConnectionTarget",
    environmentId: "environment-2",
    label: "Relay",
  };
  const bearerProfile = {
    _tag: "BearerConnectionProfile",
    connectionId: "bearer-1",
    environmentId: ENVIRONMENT,
    label: "Remote",
    httpBaseUrl: "https://remote.example.test",
    wsBaseUrl: "wss://remote.example.test",
  };
  const document = (targets: ReadonlyArray<unknown>, profiles: ReadonlyArray<unknown>) =>
    JSON.stringify({ schemaVersion: 1, targets, profiles, credentials: [], remoteDpopTokens: [] });

  it.effect("loads a stored direct target and drops the relay target beside it", () =>
    Effect.gen(function* () {
      const decoded = yield* decodeConnectionCatalogText(document([bearerTarget, relayTarget], []));

      expect(decoded.targets.map((target) => target._tag)).toEqual(["BearerConnectionTarget"]);
    }),
  );

  it.effect("drops a bearer profile that was paired through Ocean Connect", () =>
    Effect.gen(function* () {
      const decoded = yield* decodeConnectionCatalogText(
        document(
          [],
          [
            bearerProfile,
            {
              ...bearerProfile,
              connectionId: "connect-1",
              authorization: LEGACY_CONNECT_AUTHORIZATION,
            },
          ],
        ),
      );

      expect(decoded.profiles.map((profile) => profile.connectionId)).toEqual(["bearer-1"]);
    }),
  );

  it.effect("drops a removed Connect route's target and credential with its profile", () =>
    Effect.gen(function* () {
      const sshTarget = {
        _tag: "SshConnectionTarget",
        environmentId: "environment-3",
        label: "SSH",
        connectionId: "ssh-1",
      };
      const sshProfile = {
        _tag: "SshConnectionProfile",
        connectionId: "ssh-1",
        environmentId: "environment-3",
        label: "SSH",
        target: { alias: "devbox", hostname: "devbox.example.test", username: "dev", port: 22 },
      };
      const bearerCredential = { _tag: "BearerConnectionCredential", token: "token" };
      const decoded = yield* decodeConnectionCatalogText(
        JSON.stringify({
          schemaVersion: 1,
          targets: [{ ...bearerTarget, connectionId: "connect-1" }, sshTarget],
          profiles: [
            {
              ...bearerProfile,
              connectionId: "connect-1",
              authorization: LEGACY_CONNECT_AUTHORIZATION,
            },
            sshProfile,
          ],
          credentials: [
            { connectionId: "connect-1", credential: bearerCredential },
            { connectionId: "ssh-1", credential: bearerCredential },
          ],
          remoteDpopTokens: [],
        }),
      );

      expect(decoded.targets.map((target) => target.connectionId)).toEqual(["ssh-1"]);
      expect(decoded.profiles.map((profile) => profile.connectionId)).toEqual(["ssh-1"]);
      expect(decoded.credentials.map((entry) => entry.connectionId)).toEqual(["ssh-1"]);
    }),
  );
});
