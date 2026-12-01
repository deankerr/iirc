import { SqliteClient } from "@effect/sql-sqlite-bun";
import { describe, expect, it } from "@effect/vitest";
import {
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Logger,
  Option,
  References,
  Stream,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { Headers, HttpServerResponse } from "effect/http";
import { TestClock } from "effect/testing";

import { layerUploads } from "./service.ts";
import type { Settings } from "./settings.ts";
import { StoreUnavailable, UploadStore } from "./store.ts";
import { layerMemoryStore, layerSettings, settingsOn } from "./testing.ts";
import { Uploads } from "./uploads.ts";

const utf8 = (text: string) => new TextEncoder().encode(text);

/**
 * The service over a fresh in-memory database, a `Map` for the store, and fixed settings.
 * @param settings - The settings in force.
 * @param held - What the store holds.
 * @param random - The source of ids' bytes.
 * @returns The Layer.
 */
const service = (
  settings: Settings,
  held = new Map<string, Uint8Array>(),
  random: Layer.Layer<SecureRandom.SecureRandom> = SecureRandom.layerWebCrypto
) =>
  layerUploads.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerMemoryStore(held),
        layerSettings(settings),
        SqliteClient.layer({ filename: ":memory:" }),
        random
      )
    ),
    Layer.orDie
  );

/**
 * Uploads text, sent in the chunks given.
 * @param name - The file's name, if any.
 * @param chunks - The body.
 * @returns The Upload.
 */
const upload = (name: string | undefined, ...chunks: readonly string[]) =>
  Uploads.pipe(
    Effect.flatMap((uploads) =>
      uploads.upload(Stream.fromIterable(chunks.map(utf8)), Option.fromUndefinedOr(name))
    )
  );

/**
 * The text a response's body holds.
 * @param response - The response.
 * @returns Its status, and its body as text.
 */
const opened = (response: HttpServerResponse.HttpServerResponse) =>
  Effect.promise(async () => {
    const web = HttpServerResponse.toWeb(response);

    return { body: await web.text(), status: web.status };
  });

describe("an upload", () => {
  it.effect("is listed, found by its id, and served as the same bytes", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;
      const kept = yield* upload("my notes?.txt", "hello ", "world");

      expect(kept).toMatchObject({
        hasThumbnail: false,
        link: `https://files.example/${kept.id}/my-notes.txt`,
        name: "my-notes.txt",
        size: 11,
        type: "text/plain; charset=utf-8",
      });

      expect(yield* uploads.list({})).toStrictEqual({ next: null, uploads: [kept] });
      expect(yield* uploads.get(kept.id)).toStrictEqual(kept);

      const served = yield* opened(yield* uploads.serve(kept.id, "file", Headers.empty));

      const part = yield* opened(
        yield* uploads.serve(kept.id, "file", Headers.fromInput({ range: "bytes=6-" }))
      );

      expect([served, part]).toStrictEqual([
        { body: "hello world", status: 200 },
        { body: "world", status: 206 },
      ]);
    }).pipe(Effect.provide(service(settingsOn())))
  );

  it.effect(
    "is given an id drawn from the secure source, which a link cannot be guessed from",
    () =>
      Effect.gen(function* () {
        const kept = yield* upload("a.txt", "a");

        expect(kept.id).toBe("0000000000000000");
      }).pipe(
        Effect.provide(
          service(
            settingsOn(),
            new Map(),
            Layer.succeed(SecureRandom.SecureRandom)(
              SecureRandom.make((size) => new Uint8Array(size))
            )
          )
        )
      )
  );

  it.effect("is named for what its bytes are when it has no name", () =>
    Effect.gen(function* () {
      const kept = yield* upload(undefined, "%PDF-1.7\n");

      expect([kept.name, kept.type]).toStrictEqual(["file.pdf", "application/pdf"]);
    }).pipe(Effect.provide(service(settingsOn())))
  );

  it.effect("expires as long after it was uploaded as the settings say", () =>
    Effect.gen(function* () {
      yield* TestClock.adjust(Duration.seconds(5));

      const kept = yield* upload("a.txt", "a");

      expect([kept.uploadedAt, kept.expiresAt]).toStrictEqual([5000, 5000 + 3_600_000]);
    }).pipe(Effect.provide(service(settingsOn({ expireAfter: Option.some(Duration.hours(1)) }))))
  );
});

describe("an upload that is not kept", () => {
  const held = new Map<string, Uint8Array>();

  it.effect("is the file at the limit kept, and one byte more refused, leaving nothing", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;
      const atLimit = yield* upload("a.txt", "12345", "67890");
      const over = yield* Effect.flip(upload("b.txt", "12345", "67890", "1"));
      const page = yield* uploads.list({});

      expect(over).toMatchObject({ _tag: "UploadTooLarge", maxSize: 10 });
      expect(page.uploads.map(({ id }) => id)).toStrictEqual([atLimit.id]);
      expect([...held.keys()]).toStrictEqual([atLimit.id]);
    }).pipe(Effect.provide(service(settingsOn({ maxSize: 10 }), held)))
  );

  it.effect("is never bytes without a row, however late it is interrupted", () => {
    const stored = new Map<string, Uint8Array>();
    const putDone = Deferred.makeUnsafe<undefined>();

    // A put that finishes whole, then lets the test interrupt the upload just after it.
    const store = Layer.effect(
      UploadStore,
      UploadStore.pipe(
        Effect.map((memory) =>
          UploadStore.of({
            ...memory,
            put: (key, bytes) =>
              Effect.uninterruptible(
                memory.put(key, bytes).pipe(Effect.andThen(Deferred.succeed(putDone, undefined)))
              ),
          })
        )
      )
    ).pipe(Layer.provide(layerMemoryStore(stored)));

    return Effect.gen(function* () {
      const uploading = yield* Effect.forkChild(upload("a.txt", "hello"));

      yield* Deferred.await(putDone);
      yield* Fiber.interrupt(uploading);

      const listed = yield* (yield* Uploads).list({});

      expect(listed.uploads.map(({ id }) => id)).toStrictEqual([...stored.keys()]);
    }).pipe(
      Effect.provide(
        layerUploads.pipe(
          Layer.provide(
            Layer.mergeAll(
              store,
              layerSettings(settingsOn()),
              SqliteClient.layer({ filename: ":memory:" }),
              SecureRandom.layerWebCrypto
            )
          ),
          Layer.orDie
        )
      )
    );
  });

  it.effect("is an empty file, refused", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(upload("a.txt"));

      expect(refused).toMatchObject({ _tag: "UploadRefused", reason: "The file is empty." });
      expect((yield* (yield* Uploads).list({})).uploads).toStrictEqual([]);
    }).pipe(Effect.provide(service(settingsOn())))
  );

  it.effect("is any upload while Uploads are off, naming what is unset", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(upload("a.txt", "a"));

      expect(refused).toMatchObject({
        _tag: "UploadsOff",
        unsetOptions: ["uploads.publicUrl"],
      });
    }).pipe(Effect.provide(service({ _tag: "Off", unsetOptions: ["uploads.publicUrl"] })))
  );
});

describe("a page of uploads", () => {
  it.effect("is the newest first, and the next page begins after the last", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;
      const ids = [];

      for (const name of ["a.txt", "b.txt", "c.txt"]) {
        ids.push((yield* upload(name, name)).id);
        yield* TestClock.adjust(Duration.seconds(1));
      }

      const first = yield* uploads.list({ limit: 2 });
      const second = yield* uploads.list({ after: first.next ?? "", limit: 2 });

      expect([first.uploads.map(({ id }) => id), second.uploads.map(({ id }) => id)]).toStrictEqual(
        [[ids[2], ids[1]], [ids[0]]]
      );
      expect(second.next).toBeNull();
    }).pipe(Effect.provide(service(settingsOn())))
  );
});

describe("serving an upload", () => {
  const held = new Map<string, Uint8Array>();

  it.effect("is not found once the store no longer holds its bytes", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;
      const kept = yield* upload("a.txt", "a");

      held.clear();

      expect(yield* Effect.flip(uploads.serve(kept.id, "file", Headers.empty))).toMatchObject({
        _tag: "UnknownUpload",
      });
    }).pipe(Effect.provide(service(settingsOn(), held)))
  );

  it.effect("is unavailable, not a response, when its bytes cannot be read once opened", () => {
    const stored = new Map<string, Uint8Array>();

    // A store that holds the key, but fails on the first byte read, as an unreadable file does.
    const store = Layer.effect(
      UploadStore,
      UploadStore.pipe(
        Effect.map((memory) =>
          UploadStore.of({
            ...memory,
            read: (key, range) =>
              Effect.map(memory.read(key, range), () =>
                Stream.fail(new StoreUnavailable({ reason: "permission denied" }))
              ),
          })
        )
      )
    ).pipe(Layer.provide(layerMemoryStore(stored)));

    return Effect.gen(function* () {
      const uploads = yield* Uploads;
      const kept = yield* upload("a.txt", "a");

      expect(yield* Effect.flip(uploads.serve(kept.id, "file", Headers.empty))).toMatchObject({
        _tag: "StorageUnavailable",
        reason: "permission denied",
      });
    }).pipe(
      Effect.provide(
        layerUploads.pipe(
          Layer.provide(
            Layer.mergeAll(
              store,
              layerSettings(settingsOn()),
              SqliteClient.layer({ filename: ":memory:" }),
              SecureRandom.layerWebCrypto
            )
          ),
          Layer.orDie
        )
      )
    );
  });
});

describe("the log of an upload", () => {
  it.effect("is one line for each: what was kept, or why nothing was", () => {
    const lines: { level: string; annotations: Readonly<Record<string, string>> }[] = [];

    const keeping = Logger.make(({ fiber, logLevel }) => {
      const annotations = Object.entries(fiber.getRef(References.CurrentLogAnnotations));

      lines.push({
        annotations: Object.fromEntries(annotations.map(([name, value]) => [name, String(value)])),
        level: logLevel,
      });
    });

    return Effect.gen(function* () {
      const kept = yield* upload("a.txt", "abc");

      yield* Effect.flip(upload("b.txt", "12345678901"));

      expect(lines).toMatchObject([
        {
          annotations: {
            id: kept.id,
            name: "a.txt",
            receivedBytes: "3",
            receivedType: "text/plain; charset=utf-8",
            storedBytes: "3",
            storedType: "text/plain; charset=utf-8",
          },
          level: "Info",
        },
        { annotations: { reason: "The file is larger than 10 bytes." }, level: "Warn" },
      ]);
    }).pipe(
      Effect.provide(Layer.mergeAll(service(settingsOn({ maxSize: 10 })), Logger.layer([keeping])))
    );
  });
});
