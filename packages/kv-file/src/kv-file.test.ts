import { inspect } from "node:util";

import { BunFileSystem } from "@effect/platform-bun";
import { Context, Effect, FileSystem, Layer, Logger, References, Schema } from "effect";
import type { Scope } from "effect";
import { KeyValueStore } from "effect/persistence";
import { describe, expect, it } from "vitest";

import { layerBun } from "./index.ts";

const secret = "s3cr3t-v4lue-ZXCV";
const name = "libera-password";
const other = "oftc-password";

interface Harness {
  readonly directory: string;
  readonly file: string;
  readonly fs: FileSystem.FileSystem;
  // Opens the file again, as a second start of the Daemon would.
  readonly open: Effect.Effect<KeyValueStore.KeyValueStore, never, Scope.Scope>;
  readonly store: KeyValueStore.KeyValueStore;
}

const openOn = (build: Layer.Layer<KeyValueStore.KeyValueStore>) =>
  Effect.map(Layer.build(build), (context) => Context.get(context, KeyValueStore.KeyValueStore));

// A fresh directory with a file path in it, removed when the Scope closes.
const harness = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "iirc-kv-file-" });
  const file = `${directory}/credentials.json`;
  const open = openOn(layerBun(file, "text"));

  return { directory, file, fs, open, store: yield* open } satisfies Harness;
});

const run = async <A, E>(effect: Effect.Effect<A, E, Scope.Scope | FileSystem.FileSystem>) =>
  await Effect.runPromise(Effect.scoped(effect).pipe(Effect.provide(BunFileSystem.layer)));

const withHarness = async <A, E>(
  body: (harness: Harness) => Effect.Effect<A, E, Scope.Scope | FileSystem.FileSystem>
) => await run(harness.pipe(Effect.flatMap(body)));

const failure = <A, E>(effect: Effect.Effect<A, E>) => Effect.flip(effect);

const readDocument = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ entries: Schema.Record(Schema.String, Schema.String) }))
);

const mode = (fs: FileSystem.FileSystem, path: string) =>
  fs.stat(path).pipe(Effect.map((info) => info.mode % 0o1000));

describe("the file", () => {
  it("stays mode 0600 when it replaces a file that was more open", async () => {
    const result = await withHarness(({ file, fs, store }) =>
      Effect.gen(function* () {
        yield* fs.writeFileString(file, '{"version":1,"entries":{}}', { mode: 0o644 });
        yield* fs.chmod(file, 0o644);
        yield* store.set(name, secret);

        return yield* mode(fs, file);
      })
    );

    expect(result).toBe(0o600);
  });

  it("means an empty store when it is missing, and is not made by reading", async () => {
    const result = await withHarness(({ file, fs, store }) =>
      Effect.gen(function* () {
        const keys = yield* store.keys;
        const missing = yield* store.get(name);

        yield* store.remove(name);

        return { exists: yield* fs.exists(file), keys, missing };
      })
    );

    expect(result).toStrictEqual({ exists: false, keys: [], missing: undefined });
  });

  it("is read again by a later start", async () => {
    const value = await withHarness(({ open, store }) =>
      Effect.gen(function* () {
        yield* store.set(name, secret);
        yield* store.set(other, "two");
        yield* store.remove(other);

        const again = yield* open;

        return {
          names: [...(yield* again.keys)],
          value: yield* again.get(name),
        };
      })
    );

    expect(value).toStrictEqual({ names: [name], value: secret });
  });

  it("leaves no temporary file behind, even from an earlier crash", async () => {
    const files = await withHarness(({ directory, file, fs, store }) =>
      Effect.gen(function* () {
        yield* fs.writeFileString(`${file}.tmp`, "half a store", { mode: 0o644 });
        yield* store.set(name, secret);
        yield* store.remove(name);
        yield* store.set(other, "two");

        return yield* fs.readDirectory(directory);
      })
    );

    expect(files).toStrictEqual(["credentials.json"]);
  });
});

describe("a file of JSON values", () => {
  it("holds each value as the JSON it is, and takes no value that is not JSON", async () => {
    const result = await run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "iirc-kv-file-" });
        const file = `${directory}/data.json`;
        const store = yield* openOn(layerBun(file, "json"));

        yield* store.set("camera/quality", "80");
        yield* store.set("web/sidebar", '{"width":240}');

        const refused = yield* failure(store.set("camera/label", "front door"));
        const again = yield* openOn(layerBun(file, "json"));

        return {
          file: yield* fs.readFileString(file),
          read: yield* again.get("web/sidebar"),
          refused: refused._tag,
        };
      })
    );

    expect({
      ...result,
      file: Schema.decodeSync(Schema.fromJsonString(Schema.Json))(result.file),
    }).toStrictEqual({
      file: { entries: { "camera/quality": 80, "web/sidebar": { width: 240 } }, version: 1 },
      read: '{"width":240}',
      refused: "KeyValueStoreError",
    });
  });
});

describe("a directory that does not exist", () => {
  const missingDirectory = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "iirc-kv-file-" });
    const inside = `${directory}/not-made`;
    const store = yield* openOn(layerBun(`${inside}/credentials.json`, "text"));

    return { fs, inside, store };
  });

  it("fails every call with KeyValueStoreError, and is not created", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { fs, inside, store } = yield* missingDirectory;
        const held = yield* failure(store.set(name, secret));
        const revealed = yield* failure(store.get(name));
        const names = yield* failure(store.keys);

        return {
          created: yield* fs.exists(inside),
          tags: [held._tag, revealed._tag, names._tag],
        };
      })
    );

    expect(result).toStrictEqual({
      created: false,
      tags: ["KeyValueStoreError", "KeyValueStoreError", "KeyValueStoreError"],
    });
  });

  it("is a store again once the Owner makes the directory", async () => {
    const value = await run(
      Effect.gen(function* () {
        const { fs, inside, store } = yield* missingDirectory;

        yield* failure(store.set(name, secret));
        yield* fs.makeDirectory(inside);
        yield* store.set(name, secret);

        return yield* store.get(name);
      })
    );

    expect(value).toBe(secret);
  });
});

describe("a file that is not a store", () => {
  const bad = [
    // A decoder's message quotes a value of the wrong type, so this is where a reason that
    // carried one would show it.
    ["a value that is not a string", `{"version":1,"entries":{"${name}":["${secret}"]}}`],
  ] as const;

  it.each(bad)("is KeyValueStoreError with no value in its reason: %s", async (_what, text) => {
    const result = await withHarness(({ file, fs, store }) =>
      Effect.gen(function* () {
        yield* fs.writeFileString(file, text);

        const errors = [
          yield* failure(store.get(name)),
          yield* failure(store.keys),
          yield* failure(store.set(name, "new")),
          yield* failure(store.remove(name)),
        ];

        return { after: yield* fs.readFileString(file), errors };
      })
    );

    for (const error of result.errors) {
      expect(error._tag).toBe("KeyValueStoreError");
      expect(inspect(error, { depth: null })).not.toContain(secret);
      expect(JSON.stringify(error)).not.toContain(secret);
    }

    // A file it cannot read is never overwritten.
    expect(result.after).toBe(text);
  });

  it("is read again once the Owner fixes it", async () => {
    const value = await withHarness(({ file, fs, store }) =>
      Effect.gen(function* () {
        yield* fs.writeFileString(file, "oops");
        yield* failure(store.keys);
        yield* fs.writeFileString(file, `{"version":1,"entries":{"${name}":"${secret}"}}`);

        return yield* store.get(name);
      })
    );

    expect(value).toBe(secret);
  });

  it("is KeyValueStoreError when the path is a directory", async () => {
    const tag = await withHarness(({ file, fs, store }) =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(file);

        return (yield* failure(store.keys))._tag;
      })
    );

    expect(tag).toBe("KeyValueStoreError");
  });
});

describe("concurrent changes", () => {
  it("never lose an update", async () => {
    const result = await withHarness(({ file, fs, open, store }) =>
      Effect.gen(function* () {
        const names = Array.from({ length: 60 }, (_unused, index) => `network-${index}`);

        yield* Effect.forEach(
          names,
          (each, index) =>
            Effect.andThen(
              store.set(each, `value-${index}`),
              // Every third one is forgotten straight after, racing the holds of the rest.
              index % 3 === 0 ? store.remove(each) : Effect.void
            ),
          { concurrency: "unbounded", discard: true }
        );

        const kept = names.filter((_each, index) => index % 3 !== 0);
        const again = yield* open;

        const onDisk = readDocument(yield* fs.readFileString(file));

        return {
          disk: Object.keys(onDisk.entries).toSorted(),
          expected: [...kept].toSorted(),
          fromDisk: [...(yield* again.keys)].toSorted(),
          held: [...(yield* store.keys)].toSorted(),
        };
      })
    );

    expect(result.held).toStrictEqual(result.expected);
    expect(result.disk).toStrictEqual(result.expected);
    expect(result.fromDisk).toStrictEqual(result.expected);
  });

  it("keep the last of many holds of one name", async () => {
    const value = await withHarness(({ store }) =>
      Effect.gen(function* () {
        yield* Effect.forEach(["a", "b", "c", "d", "e"], (each) => store.set(name, each), {
          concurrency: "unbounded",
          discard: true,
        });

        return yield* store.get(name);
      })
    );

    expect(value).toBe("e");
  });
});

describe("a value", () => {
  it("never appears in an error, a log, or a rendering of the store", async () => {
    const lines: string[] = [];

    const capture = Logger.make<unknown, undefined>((options) => {
      lines.push(inspect(options, { depth: null }));
    });

    const shown = await run(
      // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.flatMap takes the effect first; it has no thisArg.
      Effect.flatMap(harness, ({ directory, file, fs, store }) =>
        Effect.gen(function* () {
          yield* Effect.logDebug("before");
          yield* store.set(name, secret);

          const names = yield* store.keys;
          const missing = yield* store.get(other);

          yield* fs.writeFileString(file, `{"version":9,"entries":{"${name}":"${secret}"}}`);

          const broken = yield* failure(
            Effect.scoped(
              openOn(layerBun(file, "text")).pipe(Effect.flatMap((again) => again.keys))
            )
          );

          const nowhere = yield* openOn(layerBun(`${directory}/missing/credentials.json`, "text"));
          const unwritable = yield* failure(nowhere.set(name, secret));

          yield* Effect.logDebug("after");

          return [store, names, missing, broken, unwritable].flatMap((each) => [
            // oxlint-disable-next-line typescript/no-base-to-string -- Its default rendering is what is under test.
            String(each),
            inspect(each, { depth: null, showHidden: true }),
            JSON.stringify(each),
          ]);
        })
      ).pipe(
        Effect.provide(Logger.layer([capture])),
        Effect.provideService(References.MinimumLogLevel, "All")
      )
    );

    expect(shown.length).toBeGreaterThan(0);
    expect(shown.join("\n")).not.toContain(secret);

    // The Logger saw every level, and so the check above is not empty.
    expect(lines.join("\n")).toContain("before");
    expect(lines.join("\n")).not.toContain(secret);
  });
});
