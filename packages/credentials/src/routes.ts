/**
 * What each of the group's endpoints does, for whichever API adds the group to handle them
 * with, by name, as module data's are given.
 *
 * @packageDocumentation
 */
import type { ScopeName } from "@iirc/module-data/contract";
import { Effect } from "effect";
import type { Redacted } from "effect";

import type { CredentialName } from "./contract.ts";
import { Credentials } from "./credentials.ts";

interface AtName {
  readonly params: { readonly name: CredentialName; readonly scope: ScopeName };
}

/** A handler for each endpoint of `CredentialsGroup`, by the endpoint's name. */
export const credentialsHandlers = Effect.gen(function* () {
  const credentials = yield* Credentials;

  return {
    forget: ({ params }: AtName) => credentials.forget(params.scope, params.name),
    list: () => credentials.listing,
    set: ({
      params,
      payload,
    }: AtName & { readonly payload: { readonly value: Redacted.Redacted } }) =>
      credentials.hold(params.scope, params.name, payload.value),
  };
});
