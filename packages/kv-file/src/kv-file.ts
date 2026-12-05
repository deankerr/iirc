import { BunFileSystem, BunPath } from "@effect/platform-bun";
import { Effect, FileSystem, Layer, Option, Path, Ref, Schema, Semaphore } from "effect";
import { KeyValueStore } from "effect/persistence";

/**
 * How a value is written in the file. `text` writes it as a JSON string, whatever it holds.
 * `json` writes the JSON it holds as that JSON, so the file reads as one document, and
 * takes no value that is not JSON.
 */
export type Values = "text" | "json";

// The file is versioned JSON. A later format is a new version, never a reinterpretation.
const fileOf = <S extends Schema.Codec<unknown, unknown>>(value: S) =>
  Schema.fromJsonString(
    Schema.Struct({ entries: Schema.Record(Schema.String, value), version: Schema.Literal(1) }),
    { space: 2 }
  );

const TextFile = fileOf(Schema.String);
const JsonFile = fileOf(Schema.Json);
const jsonOf = Schema.decodeOption(Schema.fromJsonString(Schema.Json));

type Held = ReadonlyMap<string, string>;

/** A file's text read as what it holds, and what is held written as a file's text. */
interface Format {
  readonly read: (text: string) => Option.Option<Held>;
  /** The text, or none where a value held is not one this format writes. */
  readonly write: (held: Held) => Option.Option<string>;
}

const formats: Readonly<Record<Values, Format>> = {
  json: {
    read: (text) =>
      Option.map(
        Schema.decodeOption(JsonFile)(text),
        ({ entries }) =>
          new Map(Object.entries(entries).map(([key, value]) => [key, JSON.stringify(value)]))
      ),
    write: (held) =>
      Option.map(
        Option.all(
          [...held].map(([key, value]) => Option.map(jsonOf(value), (json) => [key, json] as const))
        ),
        (entries) =>
          Schema.encodeSync(JsonFile)({ entries: Object.fromEntries(entries), version: 1 })
      ),
  },
  text: {
    read: (text) =>
      Option.map(
        Schema.decodeOption(TextFile)(text),
        ({ entries }) => new Map(Object.entries(entries))
      ),
    write: (held) =>
      Option.some(Schema.encodeSync(TextFile)({ entries: Object.fromEntries(held), version: 1 })),
  },
};

const mode = 0o600;

// Only ever a fixed phrase, a path, or the platform's own message, which names a syscall and
// a path. Never what a decoder says about the text it was given, which quotes it, and never
// a cause, which may hold it.
const failed = (method: string, message: string) =>
  new KeyValueStore.KeyValueStoreError({ message, method });

const fail = (method: string, what: string) => (error: { readonly message: string }) =>
  failed(method, `${what}: ${error.message}`);

const make = (path: string, values: Values) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const lock = yield* Semaphore.make(1);
    const loaded = yield* Ref.make<Held | undefined>(undefined);
    const format = formats[values];

    const directory = paths.dirname(path);
    const temporary = `${path}.tmp`;

    // A missing file holds nothing, but only in a directory that exists.
    const empty = (method: string) =>
      Effect.flatMap(fs.exists(directory), (exists) =>
        exists
          ? Effect.succeed<Held>(new Map())
          : Effect.fail(failed(method, `the directory ${directory} does not exist`))
      );

    const read = (method: string) =>
      fs.readFileString(path).pipe(
        Effect.flatMap((text) =>
          Effect.fromOption(format.read(text)).pipe(
            Effect.mapError(() => failed(method, `${path} is not a version 1 ${values} file`))
          )
        ),
        Effect.catchTag("PlatformError", (error) =>
          error.reason._tag === "NotFound"
            ? empty(method)
            : Effect.fail(fail(method, "read")(error))
        ),
        Effect.catchTag("PlatformError", (error) => Effect.fail(fail(method, "read")(error)))
      );

    // Only a successful load is kept, so a bad file that is fixed is read again.
    const current = (method: string) =>
      Effect.gen(function* () {
        const held = yield* Ref.get(loaded);

        if (held !== undefined) {
          return held;
        }

        const fresh = yield* read(method);

        yield* Ref.set(loaded, fresh);

        return fresh;
      });

    // Bun's `FileSystem` closes a file in a finalizer that turns a failed close into a defect,
    // so a close that fails after the write surfaces as a defect of the scope. `write` turns
    // every defect before the rename into an error with a fixed message, because what a
    // defect says is not ours to put in one.
    const stage = (text: string) =>
      Effect.scoped(
        Effect.gen(function* () {
          const file = yield* fs.open(temporary, { flag: "wx", mode });

          yield* file.writeAll(new TextEncoder().encode(text));
          yield* file.sync;
        })
      );

    // Cleanup is best effort. A temporary file that stays is removed by the next write.
    const removeTemporary = fs.remove(temporary, { force: true }).pipe(Effect.ignoreCause);

    // Writes everything held beside the file, then renames it into place. A crash leaves
    // the old file or the new one, never half of either. When this succeeds the new file is
    // what is held, and when it fails the old file still is.
    const write = (method: string, text: string) =>
      Effect.gen(function* () {
        yield* removeTemporary;
        yield* stage(text);
        yield* fs.rename(temporary, path);
      }).pipe(
        Effect.onError(() => removeTemporary),
        Effect.mapError(fail(method, "write")),
        Effect.catchDefect(() => Effect.fail(failed(method, "write: the file system failed")))
      );

    // Once the rename has happened the file is what is held, so nothing after it may stop
    // the memory from following, whether an error, a defect from closing the directory, or
    // an interruption. A directory that cannot be synced leaves the new file in place, and
    // only a power cut can then lose the rename, which the next start reads as what was
    // held before it.
    const syncDirectory = Effect.scoped(
      Effect.flatMap(fs.open(directory, { flag: "r" }), (dir) => dir.sync)
    ).pipe(Effect.ignoreCause);

    const replace = (method: string, next: Held) =>
      Option.match(format.write(next), {
        onNone: () => Effect.fail(failed(method, `a value is not one a ${values} file holds`)),
        onSome: (text) =>
          Effect.uninterruptible(
            write(method, text).pipe(
              Effect.andThen(Ref.set(loaded, next)),
              Effect.andThen(syncDirectory)
            )
          ),
      });

    const locked = <A, E>(effect: Effect.Effect<A, E>) => lock.withPermit(effect);

    // What is held, changed and written whole, unless the change leaves it as it was.
    const change = (method: string, changed: (held: Held) => Held | undefined) =>
      locked(
        Effect.gen(function* () {
          const next = changed(yield* current(method));

          if (next !== undefined) {
            yield* replace(method, next);
          }
        })
      );

    return KeyValueStore.makeStringOnly({
      clear: change("clear", (held) => (held.size === 0 ? undefined : new Map())),
      get: (key) => locked(Effect.map(current("get"), (held) => held.get(key))),
      keys: locked(Effect.map(current("keys"), (held) => [...held.keys()])),
      remove: (key) =>
        change("remove", (held) =>
          held.has(key) ? new Map([...held].filter(([other]) => other !== key)) : undefined
        ),
      set: (key, value) => change("set", (held) => new Map(held).set(key, value)),
      size: locked(Effect.map(current("size"), (held) => held.size)),
    });
  });

/**
 * A `KeyValueStore` held in the one JSON file at `path`, written whole and atomically with
 * mode `0600`, on the platform's `FileSystem` and `Path`. The file's directory must exist,
 * and the file need not. The file is read when first needed.
 * @param path - Where the file is, or will be.
 * @param values - How a value is written in the file.
 * @returns The store.
 */
export const layer = (
  path: string,
  values: Values
): Layer.Layer<KeyValueStore.KeyValueStore, never, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(KeyValueStore.KeyValueStore, make(path, values));

/**
 * {@link layer} on Bun's `FileSystem` and `Path`, for the composition root.
 * @param path - Where the file is, or will be.
 * @param values - How a value is written in the file.
 * @returns The store.
 */
export const layerBun = (path: string, values: Values): Layer.Layer<KeyValueStore.KeyValueStore> =>
  layer(path, values).pipe(Layer.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)));
