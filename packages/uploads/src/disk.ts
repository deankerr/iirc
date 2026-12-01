/**
 * The disk adapter of the upload store: each key is a file of the same name in one
 * directory. It holds no decision of its own.
 *
 * @packageDocumentation
 */
import { Effect, Exit, Random, Sink, Stream } from "effect";
import type { FileSystem, Path, PlatformError } from "effect";

import { StoreMissing, StoreUnavailable } from "./store.ts";
import type { UploadStore } from "./store.ts";

/**
 * A failure of the file system as the store's, its message kept as the reason.
 * @param what - What was being done, such as `write`.
 * @returns The mapping.
 */
const unavailable = (what: string) => (error: PlatformError.PlatformError) =>
  new StoreUnavailable({ reason: `Could not ${what} the file: ${error.message}` });

/**
 * The upload store over a directory, which is made when the first file is put. A put
 * writes to a hidden temporary name beside the key and renames it into place, so the key
 * holds nothing until every byte is written, and a put that fails or is interrupted removes
 * what it wrote.
 * @param fs - The file system.
 * @param path - Paths of the platform.
 * @param directory - Where the files are kept.
 * @returns The store.
 */
export const diskStore = (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  directory: string
): UploadStore["Service"] => {
  const fileOf = (key: string) => path.join(directory, key);

  return {
    delete: (key) =>
      fs.remove(fileOf(key), { force: true }).pipe(Effect.mapError(unavailable("delete"))),

    put: (key, bytes) =>
      Effect.gen(function* () {
        yield* fs
          .makeDirectory(directory, { recursive: true })
          .pipe(Effect.mapError(unavailable("make the directory for")));

        const suffix = yield* Random.nextIntBetween(0, 2 ** 32, { halfOpen: true });
        const temporary = fileOf(`.${key}.${suffix.toString(36)}.partial`);

        yield* Stream.run(
          bytes,
          fs.sink(temporary, { flag: "wx" }).pipe(Sink.mapError(unavailable("write")))
        ).pipe(
          Effect.andThen(
            fs.rename(temporary, fileOf(key)).pipe(Effect.mapError(unavailable("rename")))
          ),
          Effect.onExit((exit) =>
            Exit.isSuccess(exit)
              ? Effect.void
              : Effect.ignore(fs.remove(temporary, { force: true }))
          )
        );
      }),

    read: (key, range) =>
      Effect.gen(function* () {
        const file = fileOf(key);

        const info = yield* fs
          .stat(file)
          .pipe(
            Effect.mapError((error) =>
              error.reason._tag === "NotFound" ? new StoreMissing() : unavailable("read")(error)
            )
          );

        const size = Number(info.size);
        const start = Math.min(range?.start ?? 0, size);
        const end = Math.min(range?.end ?? size, size);

        return end <= start
          ? Stream.empty
          : fs
              .stream(file, { bytesToRead: end - start, offset: start })
              .pipe(Stream.mapError(unavailable("read")));
      }),
  };
};
