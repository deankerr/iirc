/**
 * The uploads service over its rows, its upload store and its settings.
 *
 * @packageDocumentation
 */
import { Instant } from "@iirc/client";
import {
  Cause,
  Clock,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Ref,
  Schema,
  Sink,
  Stream,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpServerResponse } from "effect/http";
import type { Headers } from "effect/http";
import type { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import {
  pageLimit,
  SafeName,
  StorageUnavailable,
  UnknownUpload,
  UploadId,
  UploadRefused,
  UploadsOff,
  UploadTooLarge,
} from "./contract.ts";
import type { StorageHealth, Upload, UploadPage, UploadsQuery, UploadSort } from "./contract.ts";
import { makeUploadId } from "./id.ts";
import { detectKind, headLength, kindOfType } from "./kind.ts";
import { safeName } from "./names.ts";
import { needsBytes, runSteps, stepsFor } from "./pipeline.ts";
import { makeRows, sortKeys } from "./rows.ts";
import type { After, Row, SortKey } from "./rows.ts";
import { answerOf } from "./serving.ts";
import type { Body } from "./serving.ts";
import { UploadSettings } from "./settings.ts";
import type { Settings, SettingsOn } from "./settings.ts";
import { StoreUnavailable, UploadStore } from "./store.ts";
import type { ByteRange } from "./store.ts";
import { Uploads } from "./uploads.ts";

/**
 * An Upload as a Frontend reads it, its link and expiry worked out from the settings in force.
 * @param settings - The settings in force.
 * @param row - Its row.
 * @returns The Upload.
 */
const uploadOf = (settings: SettingsOn, row: Row): Upload => {
  const upload: Upload = {
    hasThumbnail: row.hasThumbnail,
    id: row.id,
    link: `${settings.publicUrl}/${row.id}/${row.name}`,
    name: row.name,
    size: row.size,
    type: row.type,
    uploadedAt: row.uploadedAt,
  };

  return Option.match(settings.expireAfter, {
    onNone: () => upload,
    onSome: (after) => ({
      ...upload,
      expiresAt: Instant.make(row.uploadedAt + Duration.toMillis(after)),
    }),
  });
};

/**
 * Where an Upload's thumbnail is kept, beside its file.
 * @param id - The Upload's id.
 * @returns The thumbnail's key.
 */
const thumbnailKey = (id: UploadId) => `${id}.thumb`;

/** What a thumbnail is: a WebP, named for the file it shows. */
const thumbnailKind = kindOfType("image/webp");

/**
 * A cursor: the id of the last row of the page before and its value of the sort's key, as
 * `<id>.<key>`. An id holds no dot, so a name with dots in it is all key.
 * @param sort - The page's sort.
 * @param row - The last row of the page.
 * @returns The cursor.
 */
const cursorOf = (sort: UploadSort, row: Row) => `${row.id}.${sortKeys[sort](row)}`;

const decodeId = Schema.decodeUnknownOption(UploadId);
const decodeName = Schema.decodeUnknownOption(SafeName);

/**
 * The key a cursor carries, read as the sort orders by it.
 * @param sort - The sort.
 * @param key - The key as the cursor holds it.
 * @returns The key, or none for one the sort never gives.
 */
const keyOf = (sort: UploadSort, key: string): Option.Option<SortKey> => {
  if (sort === "name") {
    return decodeName(key);
  }

  const value = Number(key);

  return /^\d+$/u.test(key) && Number.isSafeInteger(value) ? Option.some(value) : Option.none();
};

/**
 * Where a cursor says the next page begins. A cursor no page of this sort gave begins
 * nowhere, so its page is empty.
 * @param sort - The page's sort.
 * @param cursor - The cursor.
 * @returns Just after which row, or none for a cursor that does not parse.
 */
const afterOf = (sort: UploadSort, cursor: string): Option.Option<After> => {
  const dot = cursor.indexOf(".");

  return dot === -1
    ? Option.none()
    : Option.zipWith(
        decodeId(cursor.slice(0, dot)),
        keyOf(sort, cursor.slice(dot + 1)),
        (id, key) => ({ id, key })
      );
};

/** What the probe of the storage read puts, reads back and deletes. */
const probeBytes = new TextEncoder().encode("iirc storage probe\n");

/**
 * How long the probe may take before the store is reported unreachable. A store that does
 * not answer would otherwise hold the read open for as long as the Frontend waits.
 */
const probeTimeout = Duration.seconds(10);

/** How long expiry waits to try again after it could not delete an Upload. */
const expiryRetry = Duration.minutes(1);

/** How many Uploads expiry deletes before it looks for more. */
const expiryBatch = 100;

/**
 * Why an upload was not kept, in words for its log line.
 * @param cause - How it ended.
 * @returns The reason.
 */
const reasonOf = (cause: Cause.Cause<unknown>): string => {
  if (Cause.hasInterruptsOnly(cause)) {
    return "The upload was interrupted.";
  }

  const error = Cause.squash(cause);

  if (error instanceof UploadsOff) {
    return `Uploads are off: ${[...error.unsetOptions, ...error.unsetCredentials].join(", ")} not set.`;
  }

  if (error instanceof UploadTooLarge) {
    return `The file is larger than ${error.maxSize} bytes.`;
  }

  if (error instanceof UploadRefused) {
    return `The file was refused: ${error.reason._tag}.`;
  }

  if (error instanceof StorageUnavailable) {
    return error.reason;
  }

  return error instanceof Error ? error.message : String(error);
};

/** A Sink that takes chunks until it holds `headLength` bytes, or the stream ends. */
const head = Sink.fold(
  (): readonly Uint8Array[] => [],
  (chunks) => chunks.reduce((total, chunk) => total + chunk.length, 0) < headLength,
  (chunks, chunk: Uint8Array) => Effect.succeed([...chunks, chunk])
);

/**
 * The chunks as one array of bytes.
 * @param chunks - The chunks.
 * @returns Their bytes, in order.
 */
const joined = (chunks: readonly Uint8Array[]) => {
  const all = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let at = 0;

  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }

  return all;
};

/**
 * What to read of the store for a body. A body of nothing still reads the first byte, so
 * bytes the store does not hold are not found, whatever the request held.
 * @param body - The body.
 * @returns The range, or none for all of it.
 */
const rangeToRead = (body: Body): ByteRange | undefined => {
  if (body._tag === "All") {
    return undefined;
  }

  return body._tag === "Part" ? body.range : { end: 1, start: 0 };
};

/** What an upload kept, and what it was given. */
interface Kept {
  readonly upload: Upload;
  readonly receivedBytes: number;
  readonly receivedType: string;
}

/**
 * Logs one line for an upload as it ends, and annotates its span: what was received and
 * kept, or why nothing was.
 * @param upload - The upload.
 * @returns Its Upload, logged.
 */
const logged = <E, R>(upload: Effect.Effect<Kept, E, R>) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((started) =>
      upload.pipe(
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            const duration = (yield* Clock.currentTimeMillis) - started;

            if (Exit.isSuccess(exit)) {
              const { receivedBytes, receivedType, upload: kept } = exit.value;

              yield* Effect.annotateCurrentSpan({
                "uploads.received.bytes": receivedBytes,
                "uploads.stored.bytes": kept.size,
                "uploads.stored.type": kept.type,
              });

              yield* Effect.logInfo("Uploaded").pipe(
                Effect.annotateLogs({
                  durationMs: duration,
                  id: kept.id,
                  name: kept.name,
                  receivedBytes,
                  receivedType,
                  storedBytes: kept.size,
                  storedType: kept.type,
                  thumbnail: kept.hasThumbnail,
                })
              );

              return;
            }

            const reason = reasonOf(exit.cause);

            yield* Effect.annotateCurrentSpan("uploads.refused", reason);

            yield* Effect.logWarning("Upload not kept").pipe(
              Effect.annotateLogs({ durationMs: duration, reason })
            );
          })
        )
      )
    ),
    Effect.map(({ upload: kept }) => kept)
  );

const storageUnavailable = (error: StoreUnavailable) =>
  Effect.fail(new StorageUnavailable({ reason: error.reason }));

/**
 * The uploads service, over the rows in the `SqlClient`'s database, whose table it makes,
 * the upload store, and the settings in force at each call. Every call is a span named for
 * it, such as `uploads.upload`, and each upload logs one line: what was kept, or why
 * nothing was.
 */
export const layerUploads: Layer.Layer<
  Uploads,
  SqlError,
  UploadSettings | UploadStore | SqlClient | SecureRandom.SecureRandom
> = Layer.effect(
  Uploads,
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const scope = yield* Effect.scope;
    const settings = yield* UploadSettings;
    const store = yield* UploadStore;
    const rows = yield* makeRows;

    const keep = <E>(
      now: SettingsOn,
      body: Stream.Stream<Uint8Array, E>,
      fileName: Option.Option<string>
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          const received = yield* Ref.make(0);

          // The body is cut off at the byte past the limit, which fails the put, so the
          // store keeps nothing of it.
          const limited = Stream.mapEffect(body, (chunk) =>
            Effect.flatMap(
              Ref.updateAndGet(received, (total) => total + chunk.length),
              (total) =>
                total > now.maxSize
                  ? Effect.fail(new UploadTooLarge({ maxSize: now.maxSize }))
                  : Effect.succeed(chunk)
            )
          );

          const [held, rest] = yield* Stream.peel(limited, head);
          const start = joined(held);

          if (start.length === 0) {
            return yield* new UploadRefused({ reason: { _tag: "Empty" } });
          }

          const kind = detectKind(start.subarray(0, headLength));
          const id = yield* Effect.provideService(makeUploadId, SecureRandom.SecureRandom, random);
          const name = safeName(Option.getOrUndefined(fileName), kind);

          yield* Effect.annotateCurrentSpan({
            "uploads.id": id,
            "uploads.name": name,
            "uploads.received.type": kind.type,
          });

          // A file a step reads whole is held in memory, up to the limit, since `Bun.Image`
          // takes no stream. Anything else streams to the store.
          const applying = stepsFor(kind, now);
          const whole = needsBytes(applying);

          const given = whole ? joined([start, ...(yield* Stream.runCollect(rest))]) : start;

          const piped = yield* runSteps(applying, kind, now, given);

          const bytes = whole
            ? Stream.make(piped.bytes)
            : Stream.concat(Stream.fromIterable(held), rest);

          // An interruption can land as a put returns, after the store kept the bytes, so
          // whatever does not end in a row is followed by deleting the file and the
          // thumbnail, which cannot be interrupted. No bytes are left that no row finds.
          const kept = yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              yield* restore(store.put(id, bytes)).pipe(
                Effect.catchIf(
                  (error): error is StoreUnavailable => error instanceof StoreUnavailable,
                  storageUnavailable
                )
              );

              // A thumbnail that cannot be kept never refuses the upload.
              const hasThumbnail =
                piped.thumbnail !== undefined &&
                (yield* restore(store.put(thumbnailKey(id), Stream.make(piped.thumbnail))).pipe(
                  Effect.as(true),
                  Effect.catchTag("StoreUnavailable", (error) =>
                    Effect.logWarning("Thumbnail not kept").pipe(
                      Effect.annotateLogs({ id, reason: error.reason }),
                      Effect.as(false)
                    )
                  )
                ));

              const recorded: Row = {
                hasThumbnail,
                id,
                name,
                size: whole ? piped.bytes.length : yield* Ref.get(received),
                type: piped.type,
                uploadedAt: Instant.make(yield* Clock.currentTimeMillis),
              };

              yield* rows.insert(recorded).pipe(
                Effect.catchTag("SqlError", (error) =>
                  Effect.fail(
                    new StorageUnavailable({
                      reason: `Could not record the upload: ${error.message}`,
                    })
                  )
                )
              );

              return recorded;
            }).pipe(
              Effect.onExit((exit) =>
                Exit.isSuccess(exit)
                  ? Effect.void
                  : Effect.andThen(
                      Effect.ignore(store.delete(id)),
                      Effect.ignore(store.delete(thumbnailKey(id)))
                    )
              )
            )
          );

          return {
            receivedBytes: yield* Ref.get(received),
            receivedType: kind.type,
            upload: uploadOf(now, kept),
          };
        })
      );

    /**
     * A thumbnail's response. A thumbnail is small, so it is read whole, which is how its
     * size is known for a range.
     * @param row - The Upload's row.
     * @param headers - The request's headers.
     * @returns The response.
     */
    const serveThumbnail = (row: Row, headers: Headers.Headers) =>
      Effect.gen(function* () {
        if (!row.hasThumbnail) {
          return yield* new UnknownUpload();
        }

        const bytes = yield* store.read(thumbnailKey(row.id)).pipe(
          Effect.flatMap(Stream.runCollect),
          Effect.map(joined),
          Effect.catchTags({
            StoreMissing: () => Effect.fail(new UnknownUpload()),
            StoreUnavailable: storageUnavailable,
          })
        );

        const answer = answerOf(headers, {
          id: row.id,
          name: safeName(row.name, thumbnailKind),
          size: bytes.length,
          type: thumbnailKind.type,
        });

        yield* Effect.annotateCurrentSpan("http.status", answer.status);

        if (answer.body._tag === "None") {
          return HttpServerResponse.empty({ headers: answer.headers, status: answer.status });
        }

        const range = answer.body._tag === "Part" ? answer.body.range : undefined;

        return HttpServerResponse.uint8Array(bytes.subarray(range?.start, range?.end), {
          contentType: thumbnailKind.type,
          headers: answer.headers,
          status: answer.status,
        });
      });

    /**
     * Removes an Upload's file and thumbnail, then its row, so a row is never left without
     * a chance to delete its bytes again.
     * @param row - Its row.
     * @returns Nothing, once it is gone.
     */
    const remove = (row: Row) =>
      Effect.gen(function* () {
        yield* store.delete(row.id);
        yield* store.delete(thumbnailKey(row.id));
        yield* rows.remove(row.id).pipe(Effect.orDie);
      }).pipe(Effect.catchTag("StoreUnavailable", storageUnavailable));

    /**
     * The row of an Upload while Uploads are on, which is when an Upload is known.
     * @param id - The Upload's id.
     * @returns Its row, and the settings in force.
     */
    const known = (id: UploadId) =>
      Effect.gen(function* () {
        const now = yield* settings.current;
        const found = yield* rows.find(id);

        if (now._tag === "Off" || Option.isNone(found)) {
          return yield* new UnknownUpload();
        }

        return { now, row: found.value };
      });

    /**
     * Puts the probe, reads it back and deletes it.
     * @returns Whether every step worked, or the reason the first that did not failed.
     */
    const probe = Effect.gen(function* () {
      const key = `probe-${yield* Effect.provideService(makeUploadId, SecureRandom.SecureRandom, random)}`;

      const tried = Effect.gen(function* () {
        yield* store
          .put(key, Stream.make(probeBytes))
          .pipe(Effect.mapError((error) => `Could not write: ${error.reason}`));

        const read = yield* store.read(key).pipe(
          Effect.flatMap(Stream.runCollect),
          Effect.map(joined),
          Effect.mapError((error) =>
            error._tag === "StoreMissing"
              ? "What was written could not be found."
              : `Could not read: ${error.reason}`
          )
        );

        if (read.length !== probeBytes.length || read.some((byte, at) => byte !== probeBytes[at])) {
          return yield* Effect.fail("What was read back differs from what was written.");
        }

        return yield* store
          .delete(key)
          .pipe(Effect.mapError((error) => `Could not delete: ${error.reason}`));
      }).pipe(
        Effect.timeoutOrElse({
          duration: probeTimeout,
          orElse: () => Effect.fail(`No answer within ${Duration.format(probeTimeout)}.`),
        }),
        // A probe that failed or ran out of time part way is deleted if it can be, so it is
        // not left behind. That runs beside the answer, within its own bound, since a store
        // that did not answer may not answer that either.
        Effect.onError(() =>
          Effect.forkIn(
            Effect.ignore(store.delete(key).pipe(Effect.timeoutOption(probeTimeout))),
            scope
          )
        )
      );

      return yield* tried.pipe(
        Effect.as({ _tag: "Reachable" as const }),
        Effect.catch((error) => Effect.succeed({ _tag: "Unreachable" as const, reason: error }))
      );
    });

    /**
     * Deletes an expired Upload, or logs why it could not.
     * @param row - Its row.
     * @returns Whether it is gone.
     */
    const expire = (row: Row) =>
      remove(row).pipe(
        Effect.andThen(
          Effect.logInfo("Upload expired").pipe(Effect.annotateLogs({ id: row.id, name: row.name }))
        ),
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not expire an upload", cause).pipe(
            Effect.annotateLogs({ id: row.id }),
            Effect.as(false)
          )
        )
      );

    /**
     * Deletes every Upload past its expiry, then waits for the next to be, for as long as
     * these settings are in force. An Upload made while it waits expires no sooner than
     * `after` from now, so with none to come it waits that long. One that cannot be deleted
     * is passed over, and tried again a little later.
     * @param after - How long an Upload lives.
     * @returns Never, until interrupted.
     */
    const expiring = (after: Duration.Duration) => {
      const lives = Duration.toMillis(after);

      const sweep: Effect.Effect<Duration.Duration> = Effect.gen(function* () {
        const cutoff = Instant.make((yield* Clock.currentTimeMillis) - lives);
        let failed = false;
        let last: Row | undefined;

        // The due rows in batches, each after the last of the one before, so a row that
        // cannot be deleted never holds back those after it.
        for (;;) {
          const due = yield* rows.uploadedBy(cutoff, expiryBatch, last);

          for (const row of due) {
            failed = !(yield* expire(row)) || failed;
          }

          last = due.at(-1);

          if (due.length < expiryBatch) {
            break;
          }
        }

        const next = yield* rows.firstAfter(cutoff);
        // Deleting took time, so the wait is from now.
        const now = yield* Clock.currentTimeMillis;

        const wait = Option.match(next, {
          onNone: () => after,
          onSome: (uploadedAt) => Duration.millis(Math.max(0, uploadedAt + lives - now)),
        });

        return failed ? Duration.min(wait, expiryRetry) : wait;
      }).pipe(
        Effect.withSpan("uploads.expire"),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not expire uploads", cause).pipe(Effect.as(expiryRetry))
        )
      );

      return Effect.forever(sweep.pipe(Effect.flatMap((wait) => Effect.sleep(wait))));
    };

    const expiryOf = (now: Settings) =>
      now._tag === "On" && Option.isSome(now.expireAfter)
        ? Stream.fromEffect(expiring(now.expireAfter.value))
        : Stream.empty;

    // Expiry follows the settings: each change stops the wait before it and starts again.
    yield* Stream.concat(Stream.fromEffect(settings.current), settings.changes).pipe(
      Stream.switchMap(expiryOf),
      Stream.runDrain,
      Effect.forkScoped
    );

    return Uploads.of({
      delete: (id) =>
        known(id).pipe(
          Effect.flatMap(({ row }) => remove(row)),
          Effect.tap(() => Effect.logInfo("Upload deleted").pipe(Effect.annotateLogs({ id }))),
          Effect.withSpan("uploads.delete", { attributes: { "uploads.id": id } })
        ),

      get: (id) =>
        known(id).pipe(
          Effect.map(({ now, row }) => uploadOf(now, row)),
          Effect.withSpan("uploads.get", { attributes: { "uploads.id": id } })
        ),

      list: (query: UploadsQuery) =>
        Effect.gen(function* () {
          const now = yield* settings.current;
          const empty: UploadPage = { next: null, uploads: [] };

          if (now._tag === "Off") {
            return empty;
          }

          const limit = Math.min(query.limit ?? pageLimit.default, pageLimit.maximum);
          const sort = query.sort ?? "newest";
          const after = query.after === undefined ? Option.none() : afterOf(sort, query.after);

          if (query.after !== undefined && Option.isNone(after)) {
            return empty;
          }

          // One row more than the page, to learn whether another page follows.
          const found = yield* rows.page({
            after: Option.getOrUndefined(after),
            kind: query.kind,
            limit: limit + 1,
            search: query.search,
            sort,
          });

          const page = found.slice(0, limit);
          const last = page.at(-1);

          return {
            next: found.length > limit && last !== undefined ? cursorOf(sort, last) : null,
            uploads: page.map((row) => uploadOf(now, row)),
          };
        }).pipe(
          Effect.withSpan("uploads.list", {
            attributes: {
              "uploads.kind": query.kind,
              "uploads.limit": query.limit,
              "uploads.search": query.search,
              "uploads.sort": query.sort,
            },
          })
        ),

      rename: (id, name) =>
        known(id).pipe(
          Effect.flatMap(({ now, row }) =>
            rows.rename(id, safeName(name, kindOfType(row.type))).pipe(
              Effect.orDie,
              Effect.flatMap(
                Option.match({
                  onNone: () => Effect.fail(new UnknownUpload()),
                  onSome: (renamed) => Effect.succeed(uploadOf(now, renamed)),
                })
              )
            )
          ),
          Effect.withSpan("uploads.rename", { attributes: { "uploads.id": id } })
        ),

      serve: (id, variant, headers) =>
        Effect.gen(function* () {
          const found = yield* rows.find(id);

          if (Option.isNone(found)) {
            return yield* new UnknownUpload();
          }

          if (variant === "thumbnail") {
            return yield* serveThumbnail(found.value, headers);
          }

          const answer = answerOf(headers, found.value);

          yield* Effect.annotateCurrentSpan("http.status", answer.status);

          const bytes = yield* store.read(id, rangeToRead(answer.body)).pipe(
            Effect.catchTags({
              StoreMissing: () => Effect.fail(new UnknownUpload()),
              StoreUnavailable: storageUnavailable,
            })
          );

          if (answer.body._tag === "None") {
            yield* Stream.runDrain(bytes).pipe(
              Effect.catchTag("StoreUnavailable", storageUnavailable)
            );

            return HttpServerResponse.empty({ headers: answer.headers, status: answer.status });
          }

          // The first byte is read before answering, so bytes that cannot be read are
          // answered unavailable, rather than a success whose body breaks off at once.
          const start = answer.body._tag === "Part" ? answer.body.range.start : 0;

          yield* store.read(id, { end: start + 1, start }).pipe(
            Effect.flatMap(Stream.runDrain),
            Effect.catchTags({
              StoreMissing: () => Effect.fail(new UnknownUpload()),
              StoreUnavailable: storageUnavailable,
            })
          );

          return HttpServerResponse.stream(bytes, {
            contentLength:
              answer.body._tag === "Part"
                ? answer.body.range.end - answer.body.range.start
                : found.value.size,
            contentType: found.value.type,
            headers: answer.headers,
            status: answer.status,
          });
        }).pipe(
          Effect.withSpan("uploads.serve", {
            attributes: { "uploads.id": id, "uploads.variant": variant },
          })
        ),

      status: settings.current.pipe(
        Effect.map((now) =>
          now._tag === "Off"
            ? {
                _tag: "Off" as const,
                unsetCredentials: now.unsetCredentials,
                unsetOptions: now.unsetOptions,
              }
            : { _tag: "On" as const, maxSize: now.maxSize }
        ),
        Effect.withSpan("uploads.status")
      ),

      storage: Effect.gen(function* () {
        const now = yield* settings.current;

        if (now._tag === "Off") {
          return yield* new UploadsOff({
            unsetCredentials: now.unsetCredentials,
            unsetOptions: now.unsetOptions,
          });
        }

        const result = yield* probe;
        const usage = yield* rows.usage;

        yield* Effect.annotateCurrentSpan("uploads.probe", result._tag);

        const health: StorageHealth = {
          probe: result,
          store: now.store._tag === "Disk" ? "disk" : "s3",
          totalBytes: usage.bytes,
          uploadCount: usage.count,
        };

        return health;
      }).pipe(Effect.withSpan("uploads.storage")),

      upload: Effect.fn("uploads.upload")(function* <E>(
        body: Stream.Stream<Uint8Array, E>,
        fileName: Option.Option<string>
      ) {
        const now = yield* settings.current;

        if (now._tag === "Off") {
          return yield* new UploadsOff({
            unsetCredentials: now.unsetCredentials,
            unsetOptions: now.unsetOptions,
          });
        }

        return yield* keep(now, body, fileName);
      }, logged),
    });
  })
);
