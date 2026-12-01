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
    // the stream. Once Bun has read the stream's end, the bytes are all sent or buffered and
    // the write runs to completion, so the object exists, as a put that completed leaves it.
    put: <E>(key: string, bytes: Stream.Stream<Uint8Array, E>) =>
      Effect.scoped(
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
            ({ writing }) => attempt(async () => await writing),
            ({ writing }, exit) =>
              Exit.hasInterrupts(exit)
                ? Effect.promise(async () => {
                    body.abandon();
                    await Promise.allSettled([writing]);
                  })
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
      ),

    // Whether the key is held is learnt from a GET, by reading its first chunk, since a HEAD
    // cannot tell a missing key from a missing bucket. Bun reads `slice(n, n)` as the one
    // byte at `n`, so an empty range reads that byte, to learn whether the key is held, and
    // gives none of it.
    read: (key, range) =>
      Effect.gen(function* () {
        const file = client.file(key);

        const reader = (
          range === undefined ? file : file.slice(range.start, Math.max(range.end, range.start + 1))
        )
          .stream()
          .getReader();

        const cancel = Effect.ignore(
          Effect.tryPromise(async () => {
            await reader.cancel();
          })
        );

        const first: Option.Option<Uint8Array> = yield* attempt(
          async () => await reader.read()
        ).pipe(
          Effect.map((read) => (read.done ? Option.none() : Option.some(read.value))),
          Effect.catch(
            (error): Effect.Effect<Option.Option<Uint8Array>, StoreMissing | StoreUnavailable> => {
              if (error._tag === "Missing") {
                return Effect.fail(new StoreMissing());
              }

              return error._tag === "PastTheEnd"
                ? Effect.succeedNone
                : Effect.fail(unavailable(error));
            }
          ),
          Effect.onError(() => cancel)
        );

        if (Option.isNone(first) || (range !== undefined && range.end <= range.start)) {
          yield* cancel;

          return Stream.empty;
        }

        const rest = new ReadableStream<Uint8Array>({
          cancel: async (reason) => {
            await reader.cancel(reason);
          },
          pull: async (into) => {
            const read = await reader.read();

            if (read.done) {
              into.close();
            } else {
              into.enqueue(read.value);
            }
          },
        });

        return Stream.concat(
          Stream.succeed(first.value),
          Stream.fromReadableStream({
            evaluate: () => rest,
            onError: (cause) => unavailable(bucketFailureOf(cause)),
          })
        );
      }),
  };
};
