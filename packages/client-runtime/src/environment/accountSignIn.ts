import { ACCOUNT_SIGN_IN_PATH, AccountSignInState } from "@ocean/contracts/account";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";

const ACCOUNT_SIGN_IN_TIMEOUT_MS = 2_500;
const isAccountSignInState = Schema.is(AccountSignInState);

/**
 * Asked only after a host refuses this device's socket: an ungated boolean that
 * tells a host requiring sign-in (older hosts, while signed out) apart from one
 * that never answered. Current hosts never require sign-in and answer `false`.
 */
export const fetchAccountSignInRequired = Effect.fn("fetchAccountSignInRequired")(function* (
  httpBaseUrl: string,
): Effect.fn.Return<boolean, never, HttpClient.HttpClient> {
  const client = yield* HttpClient.HttpClient;
  const url = new URL(ACCOUNT_SIGN_IN_PATH, httpBaseUrl).toString();
  return yield* Effect.gen(function* () {
    const response = yield* client.get(url, { headers: { accept: "application/json" } });
    const body = yield* response.json;
    return isAccountSignInState(body) ? body.required : false;
  }).pipe(
    Effect.timeoutOption(Duration.millis(ACCOUNT_SIGN_IN_TIMEOUT_MS)),
    Effect.map(Option.getOrElse(() => false)),
    Effect.orElseSucceed(() => false),
  );
});
