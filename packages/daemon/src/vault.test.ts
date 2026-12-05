import { Credentials, layerCredentials } from "@iirc/credentials";
import { CredentialName } from "@iirc/protocol/line";
import { holds, vaultLaws } from "@iirc/runtime/testing";
import { Vault } from "@iirc/runtime/vault";
import { Effect, Layer, Logger, Redacted } from "effect";
import { KeyValueStore } from "effect/persistence";
import { describe, expect, it } from "vitest";

import { layerVault } from "./vault.ts";

// The Vault over Credentials of its own, with nothing held, and nothing printed.
const fresh = layerVault.pipe(
  Layer.provideMerge(layerCredentials),
  Layer.provide(Layer.merge(KeyValueStore.layerMemory, Logger.layer([]))),
  Layer.orDie
);

describe("the Vault over the credentials", () => {
  it.each(vaultLaws)("$name", async (law) => {
    await expect(
      Effect.runPromise(holds(law, Effect.provide(Effect.service(Vault), Layer.fresh(fresh))))
    ).resolves.toBeUndefined();
  });

  it("holds what Networks name apart from every other scope", async () => {
    const seen = await Effect.runPromise(
      Effect.gen(function* () {
        const vault = yield* Vault;
        const credentials = yield* Credentials;
        const shared = CredentialName.make("shared-name");

        yield* credentials.hold("uploads", "shared-name", Redacted.make("the bucket's"));
        yield* vault.hold(shared, Redacted.make("a network's"));
        yield* vault.forget(shared);

        return {
          names: [...(yield* vault.names)],
          // A name no Credential can be held by is one the Vault does not hold.
          odd: yield* Effect.flip(vault.reveal(CredentialName.make("../uploads/shared-name"))),
          revealed: yield* Effect.flip(vault.reveal(shared)),
          uploads: [...(yield* credentials.names("uploads"))],
        };
      }).pipe(Effect.provide(Layer.fresh(fresh)))
    );

    expect(seen).toMatchObject({
      names: [],
      odd: { _tag: "CredentialMissing" },
      revealed: { _tag: "CredentialMissing" },
      uploads: ["shared-name"],
    });
  });
});
