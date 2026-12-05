/**
 * Module data: the Owner's small values, kept by scope and key, which the modules a Daemon
 * composes read but never write. A module advertises a Schema for its scope and is given
 * the scope decoded by it, now and each time it changes. Anything may be stored in a scope
 * nobody advertises, such as a Frontend's own, and a value nobody reads is kept and ignored.
 *
 * Where the values are kept is the `KeyValueStore` this is given, as JSON text under
 * `scope/key`. They may be changed there by other hands, so nothing read from it is trusted:
 * a value its key's Schema refuses is treated as unset, and named.
 *
 * @packageDocumentation
 */
import {
  Array as Arr,
  Context,
  Effect,
  Equivalence,
  Layer,
  Option,
  Ref,
  Schema,
  SchemaAST,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { KeyValueStore } from "effect/persistence";

import { DataKey, DataUnavailable, ScopeName, ValueRefused } from "./contract.ts";
import type { Advertised, AdvertisedKey, AllData, ScopeData } from "./contract.ts";

/**
 * The fields of an advertised scope, each one a key. A field decodes with no services,
 * since a scope is decoded wherever it is read.
 */
type Fields = Readonly<Record<string, Schema.Codec<unknown, unknown>>>;

/** A scope as its module is given it. */
export interface Held<A> {
  /**
   * Each key that is set to a value its Schema takes, each other key that starts as
   * something at that, and the rest absent.
   */
  readonly value: A;
  /** The keys set to a value their Schema refuses, in the Schema's order. */
  readonly refused: readonly string[];
}

/** A module's view of its own scope. */
export interface Scoped<A> {
  /** The scope now. */
  readonly current: Effect.Effect<Held<A>>;
  /** The scope now, and then again each time what it decodes to differs. */
  readonly changes: Stream.Stream<Held<A>>;
}

/** Module data, as the Daemon holds it. */
export class ModuleData extends Context.Service<
  ModuleData,
  {
    /**
     * Advertises a scope's Schema, and gives the scope decoded by it. Each field is a key,
     * and must be optional or carry a `default` annotation, so a scope with nothing set
     * still decodes. A later advertisement of the same scope replaces the earlier one.
     */
    readonly scope: <const F extends Fields>(
      name: ScopeName,
      schema: Schema.Struct<F>
    ) => Effect.Effect<Scoped<Schema.Struct<F>["Type"]>>;
    /** Every scope with a key set, as stored. */
    readonly all: Effect.Effect<AllData>;
    /** One scope's keys, as stored, with none where nothing is set. */
    readonly held: (scope: ScopeName) => Effect.Effect<ScopeData>;
    /**
     * Sets a key. A key its scope's module advertised is decoded by its Schema and stored
     * as that Schema writes it, so two spellings of one value are stored as one. Any other
     * is stored as given.
     */
    readonly set: (
      scope: ScopeName,
      key: DataKey,
      value: Schema.Json
    ) => Effect.Effect<void, ValueRefused | DataUnavailable>;
    /** Unsets a key. Unsetting one that is not set does nothing. */
    readonly unset: (scope: ScopeName, key: DataKey) => Effect.Effect<void, DataUnavailable>;
    /** Every key each advertised scope's module reads. */
    readonly advertised: Effect.Effect<Advertised>;
  }
>()("@iirc/module-data/ModuleData") {}

/** One scope's values, by key. */
type Stored = ReadonlyMap<string, Schema.Json>;

/** Every value held, by scope and then by key. */
type Values = ReadonlyMap<string, Stored>;

/** What every reader of an advertisement needs, whatever its scope decodes to. */
interface Advertisement {
  /** A value as its key's Schema writes it, or the Schema's account of why it is refused. */
  readonly canonical: (key: string, value: Schema.Json) => Effect.Effect<Schema.Json, string>;
  readonly keys: Readonly<Record<string, AdvertisedKey>>;
}

const isScopeName = Schema.is(ScopeName);
const isDataKey = Schema.is(DataKey);
const jsonOfText = Schema.decodeOption(Schema.fromJsonString(Schema.Json));
const jsonOf = Schema.decodeUnknownOption(Schema.Json);
const textOf = Schema.decodeUnknownOption(Schema.String);
const jsonOfDocument = Schema.decodeUnknownSync(Schema.Json);
const sameKeys = Arr.makeEquivalence(Equivalence.strictEqual<string>());

const unavailable = (error: KeyValueStore.KeyValueStoreError) =>
  new DataUnavailable({ reason: error.message });

const dataOf = (keys: Stored | undefined): ScopeData => Object.fromEntries(keys ?? []);

/**
 * What an advertised Schema holds, worked out once.
 * @param name - The scope's name.
 * @param schema - The scope's Schema.
 * @returns What its readers need, and how the scope decodes. It dies where a key is neither
 * optional nor starts as anything, since that scope could not be decoded with nothing set.
 */
const advertise = Effect.fnUntraced(function* <const F extends Fields>(
  name: ScopeName,
  schema: Schema.Struct<F>
) {
  const decodeScope = Schema.decodeUnknownOption(Schema.toCodecJson(schema));

  const fields = Object.entries(schema.fields).map(([key, field]) => {
    const codec = Schema.toCodecJson(field);
    const annotations = SchemaAST.resolve(field.ast);

    // What a key starts as is annotated as its decoded form, and held as the JSON its
    // Schema writes that as, so it is decoded the way a stored value is.
    const start = Option.fromUndefinedOr(annotations?.default).pipe(
      Option.flatMap(Schema.encodeUnknownOption(codec)),
      Option.flatMap(jsonOf)
    );

    return { annotations, codec, key, start };
  });

  const starts = Object.fromEntries(
    fields.flatMap(({ key, start }) => (Option.isSome(start) ? [[key, start.value]] : []))
  );

  const unset = yield* Option.match(decodeScope(starts), {
    onNone: () =>
      Effect.die(
        new Error(
          `Every key of the scope ${name} must be optional or have a default annotation its Schema takes.`
        )
      ),
    onSome: Effect.succeed,
  });

  const codecs = new Map(fields.map(({ codec, key }) => [key, codec]));

  const advertisement: Advertisement = {
    canonical: (key, value) => {
      const codec = codecs.get(key);

      return codec === undefined
        ? Effect.succeed(value)
        : Schema.decodeEffect(codec)(value).pipe(
            Effect.flatMap(Schema.encodeEffect(codec)),
            Effect.flatMap(Schema.decodeUnknownEffect(Schema.Json)),
            Effect.mapError((error) => error.message)
          );
    },
    keys: Object.fromEntries(
      fields.map(({ annotations, codec, key, start }) => [
        key,
        {
          default: start,
          description: textOf(annotations?.description),
          schema: jsonOfDocument(Schema.toJsonSchemaDocument(codec)),
        },
      ])
    ),
  };

  /**
   * The scope decoded: each key at the value stored where its Schema takes it, and
   * otherwise at what it starts as, or absent.
   * @param stored - What the scope holds.
   * @returns The scope as its module is given it.
   */
  const held = (stored: Stored | undefined): Held<Schema.Struct<F>["Type"]> => {
    const set = fields.flatMap(({ codec, key }) => {
      const value = stored?.get(key);

      return value === undefined
        ? []
        : [{ key, taken: Option.isSome(Schema.decodeOption(codec)(value)), value }];
    });

    const decoded = decodeScope({
      ...starts,
      ...Object.fromEntries(set.flatMap(({ key, taken, value }) => (taken ? [[key, value]] : []))),
    });

    // Each key is one its own field takes, so the scope decodes unless its Schema checks
    // its keys against each other, and then nothing set is trusted.
    return Option.match(decoded, {
      onNone: () => ({ refused: set.map(({ key }) => key), value: unset }),
      onSome: (value) => ({
        refused: set.flatMap(({ key, taken }) => (taken ? [] : [key])),
        value,
      }),
    });
  };

  return { advertisement, held, same: Schema.toEquivalence(Schema.toType(schema)) };
});

/**
 * Module data over the `KeyValueStore` it is given: everything stored is read once, as the
 * Layer is built, and each change is written through before it is held, so what is held is
 * what was last written here. A stored key that is not `scope/key`, or holds no JSON, is
 * left where it is and never read.
 */
export const layerModuleData: Layer.Layer<
  ModuleData,
  KeyValueStore.KeyValueStoreError,
  KeyValueStore.KeyValueStore
> = Layer.effect(ModuleData)(
  Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;

    // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach takes the iterable first; it has no thisArg.
    const read = yield* Effect.forEach(yield* store.keys, (stored) =>
      Effect.gen(function* () {
        const slash = stored.indexOf("/");
        const scope = stored.slice(0, Math.max(slash, 0));
        const key = stored.slice(slash + 1);
        const value = Option.flatMap(Option.fromUndefinedOr(yield* store.get(stored)), jsonOfText);

        if (!isScopeName(scope) || !isDataKey(key) || Option.isNone(value)) {
          yield* Effect.logWarning("Ignored a stored value that is not module data.", { stored });

          return [];
        }

        return [{ key, scope, value: value.value }];
      })
    );

    const values = yield* SubscriptionRef.make<Values>(
      new Map(
        Object.entries(Object.groupBy(read.flat(), ({ scope }) => scope)).map(
          ([scope, entries]) => [
            scope,
            new Map((entries ?? []).map(({ key, value }) => [key, value])),
          ]
        )
      )
    );

    const advertisements = yield* Ref.make<ReadonlyMap<string, Advertisement>>(new Map());
    const turn = yield* Semaphore.make(1);

    // Writing through and holding what was written are one turn, and neither is left half
    // done, so what is held never differs from the last write made here.
    const change = <E>(
      scope: ScopeName,
      key: DataKey,
      value: Effect.Effect<Option.Option<Schema.Json>, E>
    ) =>
      turn.withPermit(
        Effect.uninterruptible(
          Effect.gen(function* () {
            const next = yield* value;
            const address = `${scope}/${key}`;

            yield* Option.match(next, {
              onNone: () => store.remove(address),
              onSome: (json) => store.set(address, JSON.stringify(json)),
            }).pipe(Effect.mapError(unavailable));

            yield* SubscriptionRef.update(values, (before) => {
              const keys = new Map(before.get(scope));

              if (Option.isSome(next)) {
                keys.set(key, next.value);
              } else {
                keys.delete(key);
              }

              const after = new Map(before);

              if (keys.size === 0) {
                after.delete(scope);
              } else {
                after.set(scope, keys);
              }

              return after;
            });
          })
        )
      );

    const scope = Effect.fnUntraced(function* <const F extends Fields>(
      name: ScopeName,
      schema: Schema.Struct<F>
    ) {
      const { advertisement, held, same } = yield* advertise(name, schema);

      yield* Ref.update(advertisements, (before) => new Map(before).set(name, advertisement));

      const first = held((yield* SubscriptionRef.get(values)).get(name));

      if (first.refused.length > 0) {
        yield* Effect.logWarning("Ignored stored values their Schema refuses.", {
          keys: first.refused,
          scope: name,
        });
      }

      return {
        changes: SubscriptionRef.changes(values).pipe(
          Stream.map((all) => held(all.get(name))),
          Stream.changesWith(
            (one, other) => same(one.value, other.value) && sameKeys(one.refused, other.refused)
          )
        ),
        current: Effect.map(SubscriptionRef.get(values), (all) => held(all.get(name))),
      };
    });

    return {
      advertised: Effect.map(Ref.get(advertisements), (all): Advertised =>
        Object.fromEntries(Array.from(all, ([name, { keys }]) => [name, keys]))
      ),
      all: Effect.map(SubscriptionRef.get(values), (all): AllData =>
        Object.fromEntries(Array.from(all, ([name, keys]) => [name, dataOf(keys)]))
      ),
      held: (name) => Effect.map(SubscriptionRef.get(values), (all) => dataOf(all.get(name))),
      scope,
      set: (name, key, value) =>
        change(
          name,
          key,
          Effect.gen(function* () {
            const advertisement = (yield* Ref.get(advertisements)).get(name);

            return advertisement === undefined
              ? Option.some(value)
              : yield* advertisement.canonical(key, value).pipe(
                  Effect.asSome,
                  Effect.mapError((issue) => new ValueRefused({ issue, key, scope: name }))
                );
          })
        ),
      unset: (name, key) => change(name, key, Effect.succeedNone),
    };
  })
);
