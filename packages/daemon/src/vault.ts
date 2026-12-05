/**
 * The Runtime's Vault, over the Credentials: every Credential a Network names is held in
 * one scope of its own, so no other module's is revealed to a Network or forgotten with
 * one.
 *
 * @packageDocumentation
 */
import { Credentials } from "@iirc/credentials";
import { CredentialName as HeldName } from "@iirc/credentials/contract";
import type { CredentialsUnavailable } from "@iirc/credentials/contract";
import { CredentialName } from "@iirc/protocol/line";
import { CredentialMissing, Vault, VaultFailed } from "@iirc/runtime/vault";
import { Effect, Layer, Option, Schema } from "effect";

// The scope that holds the Credentials Networks name.
const networksScope = "networks";

// A Network may name a Credential by any text, and only some of it can be held.
const canBeHeld = Schema.is(HeldName);

const failed = (error: CredentialsUnavailable) => new VaultFailed({ reason: error.reason });

/** The Vault, over the Credentials in the scope `networks`. */
export const layerVault = Layer.effect(Vault)(
  Effect.gen(function* () {
    const credentials = yield* Credentials;

    return {
      forget: (name) =>
        canBeHeld(name)
          ? Effect.mapError(credentials.forget(networksScope, name), failed)
          : Effect.void,
      hold: (name, value) =>
        canBeHeld(name)
          ? Effect.mapError(credentials.hold(networksScope, name, value), failed)
          : Effect.fail(new VaultFailed({ reason: "A credential cannot be held by that name." })),
      names: credentials
        .names(networksScope)
        .pipe(Effect.map((names) => new Set([...names].map((name) => CredentialName.make(name))))),
      reveal: (name) =>
        canBeHeld(name)
          ? credentials.reveal(networksScope, name).pipe(
              Effect.mapError(failed),
              Effect.flatMap(
                Option.match({
                  onNone: () => Effect.fail(new CredentialMissing({ credential: name })),
                  onSome: (value) => Effect.succeed(value),
                })
              )
            )
          : Effect.fail(new CredentialMissing({ credential: name })),
    };
  })
);
