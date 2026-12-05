/**
 * Credentials: the secrets the Owner gives the Daemon to use, held by scope and name. A
 * module advertises the names it uses and is given its scope: which of them are held, now
 * and each time that changes, and a value when it asks for one. A value is `Redacted` from
 * the moment it arrives, is read from where it is kept only as it is asked for, and is
 * never listed, logged, or told to anyone as a change.
 *
 * Where the values are kept is the `KeyValueStore` this is given, under `scope/name`.
 *
 * @packageDocumentation
 */
import type { ScopeName } from "@iirc/module-data/contract";
import { ScopeName as ScopeNameSchema } from "@iirc/module-data/contract";
import {
  Context,
  Effect,
  HashSet,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
  Semaphore,
  Stream,
  Struct,
  SubscriptionRef,
} from "effect";
import { KeyValueStore } from "effect/persistence";

import { CredentialName, CredentialsUnavailable } from "./contract.ts";
import type { AdvertisedCredential, CredentialsListing } from "./contract.ts";

/** A module's view of its own scope. */
export interface Scoped<N extends string> {
  /** The value held under one of its names, or none where none is. */
  readonly reveal: (
    name: N
  ) => Effect.Effect<Option.Option<Redacted.Redacted>, CredentialsUnavailable>;
  /** Which of its names are held now. */
  readonly held: Effect.Effect<HashSet.HashSet<N>>;
  /** Which of its names are held now, and then again each time that differs. */
  readonly changes: Stream.Stream<HashSet.HashSet<N>>;
}

/** The Credentials, as the Daemon holds them. */
export class Credentials extends Context.Service<
  Credentials,
  {
    /**
     * Advertises the names a scope's module uses, and gives the scope. A later
     * advertisement of the same scope replaces the earlier one.
     */
    readonly scope: <const N extends string>(
      name: ScopeName,
      advertised: Readonly<Record<N, AdvertisedCredential>>
    ) => Effect.Effect<Scoped<N>>;
    /** Every scope that holds or uses a Credential: names, and never a value. */
    readonly listing: Effect.Effect<CredentialsListing>;
    /** The names one scope holds. */
    readonly names: (scope: ScopeName) => Effect.Effect<HashSet.HashSet<string>>;
    /** The value held under a name, or none where none is. */
    readonly reveal: (
      scope: ScopeName,
      name: CredentialName
    ) => Effect.Effect<Option.Option<Redacted.Redacted>, CredentialsUnavailable>;
    /** Holds a value under a name, replacing any earlier one. */
    readonly hold: (
      scope: ScopeName,
      name: CredentialName,
      value: Redacted.Redacted
    ) => Effect.Effect<void, CredentialsUnavailable>;
    /** Lets go of a Credential. Forgetting one that is not held does nothing. */
    readonly forget: (
      scope: ScopeName,
      name: CredentialName
    ) => Effect.Effect<void, CredentialsUnavailable>;
  }
>()("@iirc/credentials/Credentials") {}

/** The names held, by scope. Never a value. */
type Names = ReadonlyMap<string, HashSet.HashSet<string>>;

const isScopeName = Schema.is(ScopeNameSchema);
const isCredentialName = Schema.is(CredentialName);

// The store's own message names a method, a key, or a path, and never a value.
const unavailable = (error: KeyValueStore.KeyValueStoreError) =>
  new CredentialsUnavailable({ reason: error.message });

const none = HashSet.empty<string>();

/**
 * The Credentials over the `KeyValueStore` they are given. The names stored are read once,
 * as the Layer is built, and each change is written through before its name is held, so the
 * names held are those last written here. A stored key that is not `scope/name` is left
 * where it is and never read.
 */
export const layerCredentials: Layer.Layer<
  Credentials,
  KeyValueStore.KeyValueStoreError,
  KeyValueStore.KeyValueStore
> = Layer.effect(Credentials)(
  Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;

    const stored = (yield* store.keys).flatMap((key) => {
      const slash = key.indexOf("/");
      const scope = key.slice(0, Math.max(slash, 0));
      const name = key.slice(slash + 1);

      return isScopeName(scope) && isCredentialName(name) ? [{ name, scope }] : [];
    });

    const names = yield* SubscriptionRef.make<Names>(
      new Map(
        Object.entries(Object.groupBy(stored, ({ scope }) => scope)).map(([scope, entries]) => [
          scope,
          HashSet.fromIterable((entries ?? []).map(({ name }) => name)),
        ])
      )
    );

    const advertisements = yield* Ref.make<
      ReadonlyMap<string, Readonly<Record<string, AdvertisedCredential>>>
    >(new Map());

    const turn = yield* Semaphore.make(1);

    // Writing through and holding the name written are one turn, and neither is left half
    // done, so the names held never differ from the last write made here.
    const change = (
      scope: ScopeName,
      write: Effect.Effect<void, KeyValueStore.KeyValueStoreError>,
      changed: (held: HashSet.HashSet<string>) => HashSet.HashSet<string>
    ) =>
      turn.withPermit(
        Effect.uninterruptible(
          Effect.gen(function* () {
            yield* Effect.mapError(write, unavailable);

            yield* SubscriptionRef.update(names, (before) => {
              const held = changed(before.get(scope) ?? none);
              const after = new Map(before);

              if (HashSet.size(held) === 0) {
                after.delete(scope);
              } else {
                after.set(scope, held);
              }

              return after;
            });
          })
        )
      );

    const reveal = (scope: ScopeName, name: CredentialName) =>
      store.get(`${scope}/${name}`).pipe(
        Effect.map((value) => Option.map(Option.fromUndefinedOr(value), Redacted.make)),
        Effect.mapError(unavailable)
      );

    const scoped = Effect.fnUntraced(function* <const N extends string>(
      scope: ScopeName,
      advertised: Readonly<Record<N, AdvertisedCredential>>
    ) {
      const used = Struct.keys(advertised);
      const unusable = used.filter((name) => !isCredentialName(name));

      if (unusable.length > 0) {
        return yield* Effect.die(
          new Error(`The scope ${scope} cannot name a credential ${unusable.join(", ")}.`)
        );
      }

      yield* Ref.update(advertisements, (before) => new Map(before).set(scope, advertised));

      const heldOf = (all: Names): HashSet.HashSet<N> => {
        const held = all.get(scope) ?? none;

        return HashSet.fromIterable(used.filter((name) => HashSet.has(held, name)));
      };

      const view: Scoped<N> = {
        changes: SubscriptionRef.changes(names).pipe(Stream.map(heldOf), Stream.changes),
        held: Effect.map(SubscriptionRef.get(names), heldOf),
        reveal: (name) => reveal(scope, name),
      };

      return view;
    });

    return {
      forget: (scope, name) =>
        change(scope, store.remove(`${scope}/${name}`), HashSet.remove(name)).pipe(
          Effect.tap(() => Effect.logInfo("Deleted credential", { credential: name, scope }))
        ),
      hold: (scope, name, value) =>
        change(scope, store.set(`${scope}/${name}`, Redacted.value(value)), HashSet.add(name)).pipe(
          Effect.tap(() => Effect.logInfo("Saved credential", { credential: name, scope }))
        ),
      listing: Effect.gen(function* () {
        const held = yield* SubscriptionRef.get(names);
        const advertised = yield* Ref.get(advertisements);

        return Object.fromEntries(
          [...new Set([...held.keys(), ...advertised.keys()])].toSorted().map((scope) => [
            scope,
            {
              advertised: advertised.get(scope) ?? {},
              held: [...(held.get(scope) ?? none)].toSorted(),
            },
          ])
        );
      }),
      names: (scope) => Effect.map(SubscriptionRef.get(names), (all) => all.get(scope) ?? none),
      reveal,
      scope: scoped,
    };
  })
);
