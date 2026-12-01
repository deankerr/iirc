/**
 * The S3 adapter of the upload store: each key is an object of the same name in one
 * bucket, over Bun's own S3 client. What a failure means is `bucketFailureOf`'s to decide,
 * so the adapter holds no decision of its own.
 *
 * @packageDocumentation
 */
import { Effect, Exit, FiberSet, Option, Pull, Redacted, Ref, Stream } from "effect";
import type { Cause } from "effect";

import { bucketFailureOf } from "./bucket-failure.ts";
import type { BucketFailure } from "./bucket-failure.ts";
import type { StoreSettings } from "./settings.ts";
import { StoreMissing, StoreUnavailable } from "./store.ts";
import type { UploadStore } from "./store.ts";

/** Where a bucket is, and the keys to it. */
type BucketSettings = Extract<StoreSettings, { readonly _tag: "S3" }>;

const unavailable = (failure: BucketFailure) =>
  new StoreUnavailable({ reason: failure._tag === "Unavailable" ? failure.reason : failure._tag });

const attempt = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({ catch: bucketFailureOf, try: call });

/**
 * The upload store over a bucket, which must already exist, since Bun's S3 client cannot
 * make one.
 * @param bucket - The bucket, and the keys to it.
 * @returns The store.
 */
export const s3Store = (bucket: BucketSettings): UploadStore["Service"] => {
  const client = new Bun.S3Client({
    accessKeyId: bucket.accessKeyId,
    bucket: bucket.bucket,
    endpoint: bucket.endpoint,
    region: bucket.region,
    secretAccessKey: Redacted.value(bucket.secretAccessKey),
  });

  return {
    delete: (key) =>
      attempt(async () => {
        await client.delete(key);
      }).pipe(
        Effect.catch((error) =>
          error._tag === "Missing" ? Effect.void : Effect.fail(unavailable(error))
        ),
        Effect.asVoid
      ),

    // The bytes go through `write` with a body the stream fills, not through the S3 file's
    // `writer()`. On Bun 1.3, ending or closing a writer, with an error or without, completes
    // the upload with what was written so far, and a writer left unended past its first part
    // leaves an incomplete multipart upload holding those parts in the bucket. Erroring a
    // `write`'s body instead makes Bun abandon the request, or abort the multipart upload, so
    // the bucket holds nothing of it.
    //
    // `write` takes no signal, so the body is the only way to stop it. The stream is pulled
    // in this Effect's own scope, one chunk each time Bun reads, so an interrupted put errors
    // the body, waits for the write to settle, and only then interrupts the pull and closes
    // the stream. Once Bun has read the stream's end, erroring the body no longer stops the
    // write. So a put that ends interrupted, even while its stream is closing after the write
    // completed, deletes what it wrote, and the key holds nothing.
    put: <E>(key: string, bytes: Stream.Stream<Uint8Array, E>) =>
      Effect.gen(function* () {
        const written = yield* Ref.make(false);

        yield* Effect.scoped(
          Effect.gen(function* () {
            const failed = yield* Ref.make(Option.none<Cause.Cause<E>>());

            // Finalizers run last first: a pull in flight is interrupted, then the stream closes.
            const pull = yield* Stream.toPull(
              bytes.pipe(Stream.tapCause((cause) => Ref.set(failed, Option.some(cause))))
            );

            const run = yield* FiberSet.makeRuntimePromise();

            const next = pull.pipe(
              Effect.asSome,
              Pull.catchDone(() => Effect.succeedNone)
            );

            // A rejected `pull` errors the body, so a failing stream fails the write.
            const body = yield* Effect.sync(() => {
              let controller: ReadableStreamDefaultController<Uint8Array> | undefined;

              const stream = new ReadableStream<Uint8Array>(
                {
                  pull: async (into) => {
                    Option.match(await run(next), {
                      onNone: () => {
                        into.close();
                      },
                      onSome: (chunks) => {
                        for (const chunk of chunks) {
                          into.enqueue(chunk);
                        }
                      },
                    });
                  },
                  start: (into) => {
                    controller = into;
                  },
                },
                { highWaterMark: 0 }
              );

              // Erroring a body that has already ended does nothing, and its write finishes.
              const abandon = () => controller?.error(new Error("the put was interrupted"));

              return { abandon, stream };
            });

            yield* Effect.acquireUseRelease(
              Effect.sync(() => ({ writing: client.write(key, new Response(body.stream)) })),
              ({ writing }) =>
                attempt(async () => await writing).pipe(Effect.andThen(Ref.set(written, true))),
              ({ writing }, exit) =>
                Exit.hasInterrupts(exit)
                  ? Effect.promise(async () => {
                      body.abandon();

                      const [settled] = await Promise.allSettled([writing]);

                      return settled.status === "fulfilled";
                    }).pipe(Effect.flatMap((done) => Ref.set(written, done)))
                  : Effect.void
            ).pipe(
              Effect.catch((error) =>
                Ref.get(failed).pipe(
                  Effect.flatMap((own) =>
                    Option.isSome(own)
                      ? Effect.failCause(own.value)
                      : Effect.fail<E | StoreUnavailable>(unavailable(error))
                  )
                )
              )
            );
          })
        ).pipe(
          Effect.onInterrupt(() =>
            Ref.get(written).pipe(
              Effect.flatMap((done) =>
                done
                  ? Effect.promise(async () => await client.delete(key).catch(() => false))
                  : Effect.void
              )
            )
          )
        );
      }),

    // Whether the key is held is learnt from a GET of the range's first byte, read whole
    // before the bytes are, since a HEAD cannot tell a missing key from a missing bucket.
    // Nothing is opened that the caller must run to close: the bytes are a GET of their own,
    // made only when the stream runs. A range is never passed to Bun empty, since Bun reads
    // `slice(n, n)` as the one byte at `n`.
    read: (key, range) =>
      Effect.gen(function* () {
        const file = client.file(key);
        const start = range?.start ?? 0;

        const held = yield* attempt(async () => await file.slice(start, start + 1).bytes()).pipe(
          Effect.as(true),
          Effect.catch((error): Effect.Effect<boolean, StoreMissing | StoreUnavailable> => {
            if (error._tag === "Missing") {
              return Effect.fail(new StoreMissing());
            }

            return error._tag === "PastTheEnd"
              ? Effect.succeed(false)
              : Effect.fail(unavailable(error));
          })
        );

        if (!held || (range !== undefined && range.end <= range.start)) {
          return Stream.empty;
        }

        return Stream.fromReadableStream({
          evaluate: () =>
            (range === undefined ? file : file.slice(range.start, range.end)).stream(),
          onError: (cause) => unavailable(bucketFailureOf(cause)),
        });
      }),
  };
};
