import { isClientHostEnvironment } from "./clientHostEnvironment";
import {
  PrimaryConnectionTarget,
  SshConnectionTarget,
  BearerConnectionTarget,
} from "@ocean/client-runtime/connection";
import { EnvironmentId } from "@ocean/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { createLocalEnvironmentIdAtom } from "./primaryEnvironment";

const PRIMARY = EnvironmentId.make("primary");
const SERVICE = EnvironmentId.make("service");
const REMOTE = EnvironmentId.make("remote");

function localEnvironmentId(input: {
  primary: EnvironmentId | null;
  host: string | null;
  catalog: ReadonlyArray<EnvironmentId>;
}) {
  const atom = createLocalEnvironmentIdAtom({
    primaryEnvironmentIdAtom: Atom.make(input.primary),
    hostEnvironmentIdAtom: Atom.make(input.host),
    catalogValueAtom: Atom.make({ entries: new Map(input.catalog.map((id) => [id, null])) }),
  });
  return AtomRegistry.make().get(atom);
}

describe("localEnvironmentIdAtom", () => {
  it("prefers the primary environment over this machine's background service", () => {
    expect(
      localEnvironmentId({ primary: PRIMARY, host: "service", catalog: [PRIMARY, SERVICE] }),
    ).toBe(PRIMARY);
  });

  it("uses the connected background service sharing the app's Ocean home when there is no primary", () => {
    expect(localEnvironmentId({ primary: null, host: "service", catalog: [REMOTE, SERVICE] })).toBe(
      SERVICE,
    );
  });

  it("uses no environment when that service is not among the connections", () => {
    expect(localEnvironmentId({ primary: null, host: "service", catalog: [REMOTE] })).toBeNull();
    expect(localEnvironmentId({ primary: null, host: null, catalog: [REMOTE] })).toBeNull();
  });
});

it("recognizes direct browser loopback, excluding remote primaries", () => {
  const target = (httpBaseUrl: string) =>
    new PrimaryConnectionTarget({
      environmentId: PRIMARY,
      label: "Local",
      httpBaseUrl,
      wsBaseUrl: "ws://localhost/ws",
    });
  expect(isClientHostEnvironment(target("https://remote.example"))).toBe(false);
  expect(isClientHostEnvironment(target("http://localhost:3000"))).toBe(true);
  expect(isClientHostEnvironment(target("http://127.0.0.1:3000"))).toBe(true);
  expect(isClientHostEnvironment(null)).toBe(false);
  for (const target of [
    new SshConnectionTarget({ environmentId: REMOTE, label: "SSH", connectionId: "ssh-1" }),
    new BearerConnectionTarget({
      environmentId: REMOTE,
      label: "Bearer",
      connectionId: "bearer-1",
    }),
  ]) {
    expect(isClientHostEnvironment(target)).toBe(false);
  }
});
