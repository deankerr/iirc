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
import type { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import {
  pageLimit,
  StorageUnavailable,
  UnknownUpload,
  UploadId,
  UploadRefused,
  UploadsOff,
  UploadTooLarge,
} from "./contract.ts";
import type { Upload, UploadPage, UploadsQuery } from "./contract.ts";
import { makeUploadId } from "./id.ts";
import { detectKind, headLength } from "./kind.ts";
import { safeName } from "./names.ts";
import { makeRows } from "./rows.ts";
import type { After, Row } from "./rows.ts";
import { answerOf } from "./serving.ts";
import type { Body } from "./serving.ts";
import { UploadSettings } from "./settings.ts";
import type { SettingsOn } from "./settings.ts";
import { StoreUnavailable, UploadStore } from "./store.ts";
import type { ByteRange } from "./store.ts";
import { Uploads } from "./uploads.ts";

/**
 * Stands in for a call another ticket builds, so it is never silently ignored.
 * @param what - What is not built.
 * @returns A defect naming the ticket.
 */
const notYet = (what: string) => Effect.die(new Error(`${what} is not built yet (#421)`));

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

// A cursor is the instant and id of the last row of the page before, as `<instant>.<id>`.
const cursorOf = (row: Row) => `${row.uploadedAt}.${row.id}`;

const decodeId = Schema.decodeUnknownOption(UploadId);

/**
 * Where a cursor says the next page begins. A cursor no page gave begins nowhere, so its
 * page is empty.
 * @param cursor - The cursor.
 * @returns Just after which row, or none for a cursor that does not parse.
 */
const afterOf = (cursor: string): Option.Option<After> => {
  const [instant = "", id = ""] = cursor.split(".");
  const uploadedAt = Number(instant);

  return /^\d+$/u.test(instant) && Number.isSafeInteger(uploadedAt)
    ? Option.map(decodeId(id), (parsed) => ({ id: parsed, uploadedAt: Instant.make(uploadedAt) }))
    : Option.none();
};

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
    return `Uploads are off: ${error.unsetOptions.join(", ")} not set.`;
  }

  if (error instanceof UploadTooLarge) {
    return `The file is larger than ${error.maxSize} bytes.`;
  }

  if (error instanceof UploadRefused || error instanceof StorageUnavailable) {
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

/**
 * Logs one line for an upload as it ends, and annotates its span: what was kept, or why
 * nothing was.
 * @param upload - The upload.
 * @returns The same upload, logged.
 */
const logged = <E, R>(upload: Effect.Effect<Upload, E, R>) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((started) =>
      upload.pipe(
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            const duration = (yield* Clock.currentTimeMillis) - started;

            if (Exit.isSuccess(exit)) {
              const { id, name, size, type } = exit.value;

              yield* Effect.annotateCurrentSpan({
                "uploads.received.bytes": size,
                "uploads.stored.bytes": size,
                "uploads.stored.type": type,
              });

              yield* Effect.logInfo("Uploaded").pipe(
                Effect.annotateLogs({
                  durationMs: duration,
                  id,
                  name,
                  receivedBytes: size,
                  receivedType: type,
                  storedBytes: size,
                  storedType: type,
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
    )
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
            return yield* new UploadRefused({ reason: "The file is empty." });
          }

          const kind = detectKind(start.subarray(0, headLength));
          const id = yield* Effect.provideService(makeUploadId, SecureRandom.SecureRandom, random);

          const row: Omit<Row, "size" | "uploadedAt"> = {
            hasThumbnail: false,
            id,
            name: safeName(Option.getOrUndefined(fileName), kind),
            type: kind.type,
          };

          yield* Effect.annotateCurrentSpan({
            "uploads.id": row.id,
            "uploads.name": row.name,
            "uploads.received.type": kind.type,
          });

          // An interruption can land as the put returns, after the store kept the bytes, so
          // a put that does not succeed is followed by a delete, and one that does by the
          // row, neither of which can be interrupted. No bytes are left that no row finds.
          const kept = yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              yield* restore(store.put(id, Stream.concat(Stream.fromIterable(held), rest))).pipe(
                Effect.onExit((exit) =>
                  Exit.isSuccess(exit) ? Effect.void : Effect.ignore(store.delete(id))
                ),
                Effect.catchIf(
                  (error): error is StoreUnavailable => error instanceof StoreUnavailable,
                  storageUnavailable
                )
              );

              const recorded: Row = {
                ...row,
                size: yield* Ref.get(received),
                uploadedAt: Instant.make(yield* Clock.currentTimeMillis),
              };

              // Bytes with no row would be kept for nothing and never found, so they go.
              yield* rows.insert(recorded).pipe(
                Effect.catchTag("SqlError", (error) =>
                  store.delete(id).pipe(
                    Effect.ignore,
                    Effect.andThen(
                      Effect.fail(
                        new StorageUnavailable({
                          reason: `Could not record the upload: ${error.message}`,
                        })
                      )
                    )
                  )
                )
              );

              return recorded;
            })
          );

          return uploadOf(now, kept);
        })
      );

    return Uploads.of({
      delete: () => notYet("Deleting an upload"),

      get: (id) =>
        Effect.gen(function* () {
          const now = yield* settings.current;
          const found = yield* rows.find(id);

          if (now._tag === "Off" || Option.isNone(found)) {
            return yield* new UnknownUpload();
          }

          return uploadOf(now, found.value);
        }).pipe(Effect.withSpan("uploads.get", { attributes: { "uploads.id": id } })),

      list: (query: UploadsQuery) =>
        Effect.gen(function* () {
          if (
            query.search !== undefined ||
            query.kind !== undefined ||
            (query.sort !== undefined && query.sort !== "newest")
          ) {
            return yield* notYet("Searching, filtering and sorting uploads");
          }

          const now = yield* settings.current;
          const empty: UploadPage = { next: null, uploads: [] };

          if (now._tag === "Off") {
            return empty;
          }

          const limit = Math.min(query.limit ?? pageLimit.default, pageLimit.maximum);
          const after = query.after === undefined ? Option.none() : afterOf(query.after);

          if (query.after !== undefined && Option.isNone(after)) {
            return empty;
          }

          // One row more than the page, to learn whether another page follows.
          const found = yield* rows.newest(limit + 1, after);
          const page = found.slice(0, limit);
          const last = page.at(-1);

          return {
            next: found.length > limit && last !== undefined ? cursorOf(last) : null,
            uploads: page.map((row) => uploadOf(now, row)),
          };
        }).pipe(Effect.withSpan("uploads.list", { attributes: { "uploads.limit": query.limit } })),

      rename: () => notYet("Renaming an upload"),

      serve: (id, variant, headers) =>
        Effect.gen(function* () {
          const found = yield* rows.find(id);

          // Thumbnails are not made yet, so no Upload has one.
          if (variant === "thumbnail" || Option.isNone(found)) {
            return yield* new UnknownUpload();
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
            ? { _tag: "Off" as const, unsetOptions: now.unsetOptions }
            : { _tag: "On" as const, maxSize: now.maxSize }
        ),
        Effect.withSpan("uploads.status")
      ),

      storage: notYet("The storage check"),

      upload: Effect.fn("uploads.upload")(function* <E>(
        body: Stream.Stream<Uint8Array, E>,
        fileName: Option.Option<string>
      ) {
        const now = yield* settings.current;

        if (now._tag === "Off") {
          return yield* new UploadsOff({ unsetOptions: now.unsetOptions });
        }

        return yield* keep(now, body, fileName);
      }, logged),
    });
  })
);
