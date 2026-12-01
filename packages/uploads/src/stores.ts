/**
 * The upload store the settings in force name, chosen again on every call, so a change of
 * store takes effect at the next call with no restart.
 *
 * @packageDocumentation
 */
import { Effect, FileSystem, Layer, Path, Ref, Stream } from "effect";

import { diskStore } from "./disk.ts";
import { s3Store } from "./s3.ts";
import { UploadSettings } from "./settings.ts";
import { StoreUnavailable, UploadStore } from "./store.ts";

/**
 * The upload store named by the settings in force at each call: the disk adapter at its
 * directory, the S3 adapter over its bucket, or none while Uploads are off. Each call is a span, `uploads.store.put`,
 * `uploads.store.read` or `uploads.store.delete`, naming the store and the key.
 */
export const layerStore: Layer.Layer<
  UploadStore,
  never,
  UploadSettings | FileSystem.FileSystem | Path.Path
> = Layer.effect(
  UploadStore,
  Effect.gen(function* () {
    const settings = yield* UploadSettings;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const inForce = settings.current.pipe(
      Effect.flatMap((now) => {
        if (now._tag === "Off") {
          return Effect.fail(new StoreUnavailable({ reason: "Uploads are off." }));
        }

        return now.store._tag === "Disk"
          ? Effect.succeed({ name: "disk", store: diskStore(fs, path, now.store.directory) })
          : Effect.succeed({ name: "s3", store: s3Store(now.store) });
      })
    );

    const using = <A, E>(
      span: string,
      attributes: Readonly<Record<string, string | number>>,
      call: (store: UploadStore["Service"]) => Effect.Effect<A, E>
    ) =>
      inForce.pipe(
        Effect.tap(({ name }) => Effect.annotateCurrentSpan("uploads.store", name)),
        Effect.flatMap(({ store }) => call(store)),
        Effect.withSpan(span, { attributes })
      );

    return UploadStore.of({
      delete: (key) =>
        using("uploads.store.delete", { "uploads.key": key }, (store) => store.delete(key)),

      put: (key, bytes) =>
        Effect.gen(function* () {
          const written = yield* Ref.make(0);

          const counted = Stream.tap(bytes, (chunk) =>
            Ref.update(written, (total) => total + chunk.length)
          );

          yield* using("uploads.store.put", { "uploads.key": key }, (store) =>
            store
              .put(key, counted)
              .pipe(
                Effect.ensuring(
                  Effect.flatMap(Ref.get(written), (total) =>
                    Effect.annotateCurrentSpan("uploads.bytes", total)
                  )
                )
              )
          );
        }),

      read: (key, range) =>
        using(
          "uploads.store.read",
          range === undefined
            ? { "uploads.key": key }
            : {
                "uploads.key": key,
                "uploads.range.end": range.end,
                "uploads.range.start": range.start,
              },
          (store) => store.read(key, range)
        ),
    });
  })
);
