/**
 * What each of the group's endpoints does, for whichever API adds the group to handle them
 * with. The API decides the path they are under and who may ask, which changes the type of
 * every handler it builds, so they are given here by name and not as a built group.
 *
 * @packageDocumentation
 */
import { Effect } from "effect";
import type { Schema } from "effect";

import type { DataKey, ScopeName } from "./contract.ts";
import { ModuleData } from "./module-data.ts";

interface InScope {
  readonly params: { readonly scope: ScopeName };
}

interface AtKey {
  readonly params: { readonly key: DataKey; readonly scope: ScopeName };
}

/** A handler for each endpoint of `ModuleDataGroup`, by the endpoint's name. */
export const moduleDataHandlers = Effect.gen(function* () {
  const data = yield* ModuleData;

  return {
    all: () => data.all,
    schemas: () => data.advertised,
    scope: ({ params }: InScope) => data.held(params.scope),
    set: ({ params, payload }: AtKey & { readonly payload: Schema.Json }) =>
      data.set(params.scope, params.key, payload),
    unset: ({ params }: AtKey) => data.unset(params.scope, params.key),
  };
});
