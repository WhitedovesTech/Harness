import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { fetchAccountSignInRequired } from "./accountSignIn.ts";
import * as RpcHttp from "../rpc/http.ts";

const respond = (response: () => Response) => {
  const calls: Array<string> = [];
  const fetchFn = ((input) => {
    calls.push(String(input));
    return Promise.resolve(response());
  }) satisfies typeof globalThis.fetch;
  return { calls, fetchFn };
};

describe("fetchAccountSignInRequired", () => {
  it.effect("reads the host's ungated sign-in state", () =>
    Effect.gen(function* () {
      const fetch = respond(() => Response.json({ required: true }));
      const required = yield* fetchAccountSignInRequired("http://mac-mini.local:4317").pipe(
        Effect.provide(RpcHttp.layerRemoteHttpClient(fetch.fetchFn)),
      );
      expect(required).toBe(true);
      expect(fetch.calls).toEqual(["http://mac-mini.local:4317/.well-known/ocean/account-sign-in"]);
    }),
  );

  it.effect(
    "treats a signed-in host, an unknown body, and an unreachable host as not required",
    () =>
      Effect.gen(function* () {
        const signedIn = respond(() => Response.json({ required: false }));
        expect(
          yield* fetchAccountSignInRequired("http://mac-mini.local:4317").pipe(
            Effect.provide(RpcHttp.layerRemoteHttpClient(signedIn.fetchFn)),
          ),
        ).toBe(false);

        const unknown = respond(() => Response.json({ signedIn: true }));
        expect(
          yield* fetchAccountSignInRequired("http://mac-mini.local:4317").pipe(
            Effect.provide(RpcHttp.layerRemoteHttpClient(unknown.fetchFn)),
          ),
        ).toBe(false);

        const unreachable = respond(() => new Response("not found", { status: 404 }));
        expect(
          yield* fetchAccountSignInRequired("http://mac-mini.local:4317").pipe(
            Effect.provide(RpcHttp.layerRemoteHttpClient(unreachable.fetchFn)),
          ),
        ).toBe(false);
      }),
  );
});
