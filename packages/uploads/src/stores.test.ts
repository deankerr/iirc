import { BunFileSystem, BunPath } from "@effect/platform-bun";
import { describe, expect, it } from "@effect/vitest";
import { Data, Effect, FileSystem, Layer, Stream } from "effect";

import { UploadStore } from "./store.ts";
import { layerStore } from "./stores.ts";
import { layerSettings, settingsOn } from "./testing.ts";

const utf8 = (text: string) => new TextEncoder().encode(text);

class CutOff extends Data.TaggedError("CutOff") {}

/**
 * The store on disk, in a directory of its own that is removed afterwards.
 * @param test - What to do with the store, given the file system and the directory's path.
 * @returns The test.
 */
const onDisk = <A, E>(
  test: (
    store: UploadStore["Service"],
    fs: FileSystem.FileSystem,
    directory: string
  ) => Effect.Effect<A, E>
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = `${yield* fs.makeTempDirectoryScoped()}/uploads`;
    const store = layerSettings(settingsOn({ store: { _tag: "Disk", directory } }));

    return yield* UploadStore.pipe(
      Effect.flatMap((service) => test(service, fs, directory)),
      Effect.provide(layerStore.pipe(Layer.provide(store)))
    );
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)));

describe("the store on disk", () => {
  it.effect("keeps what is put, whole and in part, and has nothing under another key", () =>
    onDisk((store) =>
      Effect.gen(function* () {
        yield* store.put("a", Stream.make(utf8("hello "), utf8("world")));

        const read = (range?: { start: number; end: number }) =>
          store
            .read("a", range)
            .pipe(Effect.flatMap((bytes) => Stream.mkString(Stream.decodeText(bytes))));

        expect([yield* read(), yield* read({ end: 100, start: 6 })]).toStrictEqual([
          "hello world",
          "world",
        ]);
        expect(yield* Effect.flip(store.read("b"))).toMatchObject({ _tag: "StoreMissing" });
      })
    )
  );

  it.effect("leaves no file at all when what is put fails part way", () =>
    onDisk((store, fs, directory) =>
      Effect.gen(function* () {
        const failing = Stream.concat(Stream.make(utf8("half")), Stream.fail(new CutOff()));
        const failed = yield* Effect.flip(store.put("a", failing));
        const files = yield* fs.readDirectory(directory);

        expect([failed, files]).toStrictEqual([new CutOff(), []]);
      })
    )
  );
});
