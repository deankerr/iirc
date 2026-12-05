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

import { isLosslessWebp } from "./animation.ts";
import { StorageUnavailable, UploadId, UploadsOff } from "./contract.ts";
import type { UploadPage } from "./contract.ts";
import {
  animated,
  cameraName,
  claimedPng,
  holds,
  phoneJpeg,
  translucentPng,
} from "./images.fixture.ts";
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
 * The service over a fresh in-memory database, the store given, and Uploads on.
 * @param store - The upload store.
 * @returns The Layer.
 */
const withStore = (store: Layer.Layer<UploadStore>) =>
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

      expect(refused).toMatchObject({ _tag: "UploadRefused", reason: { _tag: "Empty" } });
      expect((yield* (yield* Uploads).list({})).uploads).toStrictEqual([]);
    }).pipe(Effect.provide(service(settingsOn())))
  );

  it.effect("is any upload while Uploads are off, naming what is unset", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(upload("a.txt", "a"));

      expect(refused).toMatchObject({
        _tag: "UploadsOff",
        unsetCredentials: [],
        unsetOptions: ["publicUrl"],
      });
    }).pipe(
      Effect.provide(service({ _tag: "Off", unsetCredentials: [], unsetOptions: ["publicUrl"] }))
    )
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

/**
 * Uploads bytes.
 * @param name - The file's name.
 * @param bytes - The body.
 * @returns The Upload.
 */
const uploadBytes = (name: string, bytes: Uint8Array) =>
  Uploads.pipe(Effect.flatMap((uploads) => uploads.upload(Stream.make(bytes), Option.some(name))));

/**
 * The bytes a response's body holds.
 * @param response - The response.
 * @returns Its status, type and bytes.
 */
const bytesOf = (response: HttpServerResponse.HttpServerResponse) =>
  Effect.promise(async () => {
    const web = HttpServerResponse.toWeb(response);

    return {
      bytes: new Uint8Array(await web.arrayBuffer()),
      status: web.status,
      type: web.headers.get("content-type"),
    };
  });

/**
 * What `Bun.Image` reads of an image's header.
 * @param bytes - The image.
 * @returns Its size and format.
 */
const sizeOf = (bytes: Uint8Array) =>
  Effect.promise(async () => await new Bun.Image(bytes).metadata());

// Images are fitted inside 64 px, so the fixtures stay small.
const images = (process: boolean) => settingsOn({ images: { maxEdge: 64, process } });

describe("an image", () => {
  const held = new Map<string, Uint8Array>();

  it.effect("that is large comes back smaller, still a JPEG, upright, without EXIF", () =>
    Effect.gen(function* () {
      // Stored 200 by 100, on its side, with EXIF saying to turn it upright.
      const sent = yield* Effect.promise(async () => await phoneJpeg(200, 100));
      const kept = yield* uploadBytes("photo.jpg", sent);
      const stored = held.get(kept.id) ?? new Uint8Array();

      expect({
        exif: holds(stored, "Exif") || holds(stored, cameraName),
        size: yield* sizeOf(stored),
        smaller: kept.size < sent.length,
        type: kept.type,
      }).toStrictEqual({
        exif: false,
        size: { format: "jpeg", height: 64, width: 32 },
        smaller: true,
        type: "image/jpeg",
      });
      expect(kept.size).toBe(stored.length);
    }).pipe(Effect.provide(service(images(true), held)))
  );

  it.effect("that is small is not enlarged, and keeps its transparency", () =>
    Effect.gen(function* () {
      const sent = yield* Effect.promise(async () => await translucentPng(20, 10));
      const kept = yield* uploadBytes("dot.png", sent);
      const stored = held.get(kept.id) ?? new Uint8Array();

      // A PNG's colour type, in its header, is 6 for colour with alpha.
      expect([yield* sizeOf(stored), stored[25]]).toStrictEqual([
        { format: "png", height: 10, width: 20 },
        6,
      ]);
    }).pipe(Effect.provide(service(images(true), held)))
  );

  it.effect("that is a lossless WebP stays lossless", () =>
    Effect.gen(function* () {
      const sent = yield* Effect.promise(
        async () =>
          await new Bun.Image(await translucentPng(100, 50)).webp({ lossless: true }).bytes()
      );

      const kept = yield* uploadBytes("art.webp", sent);
      const stored = held.get(kept.id) ?? new Uint8Array();

      expect([yield* sizeOf(stored), isLosslessWebp(stored)]).toStrictEqual([
        { format: "webp", height: 32, width: 64 },
        true,
      ]);
    }).pipe(Effect.provide(service(images(true), held)))
  );

  it.effect("that is animated comes back byte for byte, with a thumbnail of its first frame", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;
      const sent = animated(yield* Effect.promise(async () => await translucentPng(200, 100)));
      const kept = yield* uploadBytes("moving.png", sent);
      const thumbnail = yield* bytesOf(yield* uploads.serve(kept.id, "thumbnail", Headers.empty));

      expect(held.get(kept.id)).toStrictEqual(sent);
      expect([kept.hasThumbnail, thumbnail.type, yield* sizeOf(thumbnail.bytes)]).toStrictEqual([
        true,
        "image/webp",
        { format: "webp", height: 100, width: 200 },
      ]);
    }).pipe(Effect.provide(service(images(true), held)))
  );

  it.effect("is stored as sent with processing off, and still has a thumbnail", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;
      const sent = yield* Effect.promise(async () => await phoneJpeg(1000, 500));
      const kept = yield* uploadBytes("photo.jpg", sent);
      const thumbnail = yield* bytesOf(yield* uploads.serve(kept.id, "thumbnail", Headers.empty));

      expect(held.get(kept.id)).toStrictEqual(sent);
      expect([kept.hasThumbnail, yield* sizeOf(thumbnail.bytes)]).toStrictEqual([
        true,
        { format: "webp", height: 480, width: 240 },
      ]);
    }).pipe(Effect.provide(service(images(false), held)))
  );

  it.effect("whose thumbnail cannot be made is kept without one", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;
      const sent = claimedPng(20_000, 20_000);
      const kept = yield* uploadBytes("huge.png", sent);

      expect([kept.hasThumbnail, held.get(kept.id)]).toStrictEqual([false, sent]);
      expect(yield* Effect.flip(uploads.serve(kept.id, "thumbnail", Headers.empty))).toMatchObject({
        _tag: "UnknownUpload",
      });
    }).pipe(Effect.provide(service(images(false), held)))
  );
});

describe("an image whose thumbnail the store cannot keep", () => {
  const held = new Map<string, Uint8Array>();

  // A store that keeps files, and is unavailable for a thumbnail.
  const store = Layer.effect(
    UploadStore,
    UploadStore.pipe(
      Effect.map((memory) =>
        UploadStore.of({
          ...memory,
          put: (key, bytes) =>
            key.endsWith(".thumb")
              ? Effect.fail(new StoreUnavailable({ reason: "full" }))
              : memory.put(key, bytes),
        })
      )
    )
  ).pipe(Layer.provide(layerMemoryStore(held)));

  it.effect("is kept, without a thumbnail", () =>
    Effect.gen(function* () {
      const sent = yield* Effect.promise(async () => await translucentPng(20, 10));
      const kept = yield* uploadBytes("dot.png", sent);

      expect([kept.hasThumbnail, (yield* (yield* Uploads).list({})).uploads]).toStrictEqual([
        false,
        [kept],
      ]);
      expect([...held.keys()]).toStrictEqual([kept.id]);
    }).pipe(
      Effect.provide(
        layerUploads.pipe(
          Layer.provide(
            Layer.mergeAll(
              store,
              layerSettings(images(true)),
              SqliteClient.layer({ filename: ":memory:" }),
              SecureRandom.layerWebCrypto
            )
          ),
          Layer.orDie
        )
      )
    )
  );
});

describe("an image that is refused", () => {
  const held = new Map<string, Uint8Array>();

  it.effect.each([
    {
      bytes: Uint8Array.from([
        0,
        0,
        0,
        24,
        ...new TextEncoder().encode("ftypheic"),
        ...new Uint8Array(12),
      ]),
      name: "a HEIC",
      reason: { _tag: "UnsupportedType", type: "image/heic" },
    },
    {
      bytes: claimedPng(20_000, 20_000),
      name: "one over 100 megapixels",
      reason: { _tag: "TooManyPixels", maxPixels: 100_000_000 },
    },
    {
      bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]),
      name: "one the decoder cannot read",
      reason: { _tag: "Unreadable" },
    },
  ])("is $name, leaving nothing", ({ bytes, reason }) =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;
      const refused = yield* Effect.flip(uploadBytes("image", bytes));

      expect(refused).toMatchObject({ _tag: "UploadRefused", reason });
      expect([(yield* uploads.list({})).uploads, held.size]).toStrictEqual([[], 0]);
    }).pipe(Effect.provide(service(images(true), held)))
  );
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

      yield* Effect.flip(upload("b.txt", "1".repeat(10_001)));

      const sent = yield* Effect.promise(async () => await translucentPng(200, 100));
      const image = yield* uploadBytes("c.png", sent);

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
        { annotations: { reason: "The file is larger than 10000 bytes." }, level: "Warn" },
        {
          annotations: {
            receivedBytes: String(sent.length),
            receivedType: "image/png",
            storedBytes: String(image.size),
            storedType: "image/png",
            thumbnail: "true",
          },
          level: "Info",
        },
      ]);
      expect(image.size).not.toBe(sent.length);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          service(settingsOn({ images: { maxEdge: 64, process: true }, maxSize: 10_000 })),
          Logger.layer([keeping])
        )
      )
    );
  });
});

describe("renaming an upload", () => {
  it.effect("parses the name, keeps the extension of its type, and keeps its id", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;
      const kept = yield* upload("a.txt", "hello");
      const renamed = yield* uploads.rename(kept.id, "my report?.png");

      expect(renamed).toStrictEqual({
        ...kept,
        link: `https://files.example/${kept.id}/my-report.txt`,
        name: "my-report.txt",
      });
      expect(yield* uploads.get(kept.id)).toStrictEqual(renamed);
      expect(yield* opened(yield* uploads.serve(kept.id, "file", Headers.empty))).toStrictEqual({
        body: "hello",
        status: 200,
      });
    }).pipe(Effect.provide(service(settingsOn())))
  );

  it.effect("is an unknown upload when none has the id", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;

      expect(
        (yield* Effect.flip(uploads.rename(UploadId.make("0000000000000000"), "b.txt")))._tag
      ).toBe("UnknownUpload");
    }).pipe(Effect.provide(service(settingsOn())))
  );
});

describe("deleting an upload", () => {
  const held = new Map<string, Uint8Array>();

  it.effect("removes its row, its file and its thumbnail, so its link is not found", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;
      const sent = yield* Effect.promise(async () => await translucentPng(20, 10));
      const kept = yield* uploadBytes("dot.png", sent);
      const before = [...held.keys()].toSorted();

      yield* uploads.delete(kept.id);

      const errors = yield* Effect.all([
        Effect.flip(uploads.get(kept.id)),
        Effect.flip(uploads.serve(kept.id, "file", Headers.empty)),
        Effect.flip(uploads.serve(kept.id, "thumbnail", Headers.empty)),
        Effect.flip(uploads.delete(kept.id)),
      ]);

      expect({
        after: [...held.keys()],
        before,
        errors: errors.map(({ _tag }) => _tag),
        listed: (yield* uploads.list({})).uploads,
      }).toStrictEqual({
        after: [],
        before: [kept.id, `${kept.id}.thumb`],
        errors: ["UnknownUpload", "UnknownUpload", "UnknownUpload", "UnknownUpload"],
        listed: [],
      });
    }).pipe(Effect.provide(service(settingsOn(), held)))
  );
});

describe("deleting an upload while the store cannot be reached", () => {
  let storeDown = false;

  const store = Layer.effect(
    UploadStore,
    UploadStore.pipe(
      Effect.map((memory) =>
        UploadStore.of({
          ...memory,
          delete: (key) =>
            storeDown ? Effect.fail(new StoreUnavailable({ reason: "down" })) : memory.delete(key),
        })
      )
    )
  ).pipe(Layer.provide(layerMemoryStore()));

  it.effect("keeps its row, so deleting again finishes the job", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;
      const kept = yield* upload("a.txt", "a");

      storeDown = true;
      const failed = yield* Effect.flip(uploads.delete(kept.id));
      const still = yield* uploads.get(kept.id);
      storeDown = false;

      yield* uploads.delete(kept.id);

      expect([failed, still, (yield* uploads.list({})).uploads]).toStrictEqual([
        new StorageUnavailable({ reason: "down" }),
        kept,
        [],
      ]);
    }).pipe(Effect.provide(withStore(store)))
  );
});

/**
 * Whether an Upload is still there, once expiry has had its turn. Expiry is a fiber of its
 * own, so a read waits until it has run as far as the clock allows.
 * @param id - The Upload's id.
 * @returns Whether it is still found.
 */
const stillThere = (id: UploadId) =>
  Effect.gen(function* () {
    yield* Effect.yieldNow;
    yield* Effect.yieldNow;

    return Option.isSome(yield* Effect.option((yield* Uploads).get(id)));
  });

/**
 * The names a page holds, in its order.
 * @param page - The page.
 * @returns Its names.
 */
const names = (page: UploadPage) => page.uploads.map(({ name }) => name);

describe("an upload past its expiry", () => {
  const held = new Map<string, Uint8Array>();

  it.effect("is removed with its bytes when it expires, and not a moment before", () =>
    Effect.gen(function* () {
      const early = yield* upload("early.txt", "a");

      yield* TestClock.adjust(Duration.minutes(30));

      const late = yield* upload("late.txt", "b");

      yield* TestClock.adjust(Duration.minutes(30).pipe(Duration.subtract(Duration.millis(1))));
      const beforeExpiry = [yield* stillThere(early.id), yield* stillThere(late.id)];

      yield* TestClock.adjust(Duration.millis(1));
      const atExpiry = [yield* stillThere(early.id), yield* stillThere(late.id)];
      const heldAtExpiry = [...held.keys()];

      yield* TestClock.adjust(Duration.minutes(30));
      const later = [yield* stillThere(early.id), yield* stillThere(late.id)];

      expect({ atExpiry, beforeExpiry, heldAtExpiry, later }).toStrictEqual({
        atExpiry: [false, true],
        beforeExpiry: [true, true],
        heldAtExpiry: [late.id],
        later: [false, false],
      });
      expect(held.size).toBe(0);
    }).pipe(
      Effect.provide(service(settingsOn({ expireAfter: Option.some(Duration.hours(1)) }), held))
    )
  );
});

describe("expiry while one upload cannot be deleted", () => {
  const stuck = new Set<string>();

  const store = Layer.effect(
    UploadStore,
    UploadStore.pipe(
      Effect.map((memory) =>
        UploadStore.of({
          ...memory,
          delete: (key) =>
            stuck.has(key)
              ? Effect.fail(new StoreUnavailable({ reason: "locked" }))
              : memory.delete(key),
        })
      )
    )
  ).pipe(Layer.provide(layerMemoryStore()));

  it.effect("still removes the others, and the one that failed once it can be", () =>
    Effect.gen(function* () {
      const first = yield* upload("first.txt", "a");

      stuck.add(first.id);
      yield* TestClock.adjust(Duration.seconds(1));

      const second = yield* upload("second.txt", "b");

      yield* TestClock.adjust(Duration.hours(1));
      const whileStuck = [yield* stillThere(first.id), yield* stillThere(second.id)];

      stuck.clear();
      yield* TestClock.adjust(Duration.minutes(1));
      const afterRetry = [yield* stillThere(first.id), yield* stillThere(second.id)];

      expect({ afterRetry, whileStuck }).toStrictEqual({
        afterRetry: [false, false],
        whileStuck: [true, false],
      });
    }).pipe(
      Effect.provide(
        layerUploads.pipe(
          Layer.provide(
            Layer.mergeAll(
              store,
              layerSettings(settingsOn({ expireAfter: Option.some(Duration.hours(1)) })),
              SqliteClient.layer({ filename: ":memory:" }),
              SecureRandom.layerWebCrypto
            )
          ),
          Layer.orDie
        )
      )
    )
  );
});

describe("expiry whose deleting takes time", () => {
  // A store whose every delete takes 100 ms.
  const store = Layer.effect(
    UploadStore,
    UploadStore.pipe(
      Effect.map((memory) =>
        UploadStore.of({
          ...memory,
          delete: (key) => Effect.andThen(Effect.sleep(Duration.millis(100)), memory.delete(key)),
        })
      )
    )
  ).pipe(Layer.provide(layerMemoryStore()));

  it.effect("removes the next upload when it expires, not as late as deleting took", () =>
    Effect.gen(function* () {
      const first = yield* upload("first.txt", "a");

      yield* TestClock.adjust(Duration.millis(100));

      const second = yield* upload("second.txt", "b");

      // The first expires at 1 s, and its file and thumbnail take 200 ms to delete, by
      // when the second, due at 1.1 s, is past its expiry.
      yield* TestClock.adjust(Duration.millis(900));
      yield* TestClock.adjust(Duration.millis(100));
      yield* TestClock.adjust(Duration.millis(100));
      const firstGone = !(yield* stillThere(first.id));

      yield* TestClock.adjust(Duration.millis(200));

      expect([firstGone, yield* stillThere(second.id)]).toStrictEqual([true, false]);
    }).pipe(
      Effect.provide(
        layerUploads.pipe(
          Layer.provide(
            Layer.mergeAll(
              store,
              layerSettings(settingsOn({ expireAfter: Option.some(Duration.seconds(1)) })),
              SqliteClient.layer({ filename: ":memory:" }),
              SecureRandom.layerWebCrypto
            )
          ),
          Layer.orDie
        )
      )
    )
  );
});

describe("a search of uploads", () => {
  it.effect("matches a name whatever the case of letters outside ASCII", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;

      yield* upload("Été.txt", "a");
      yield* upload("winter.txt", "b");
      yield* upload("ΟΣΑ.txt", "c");

      expect([
        names(yield* uploads.list({ search: "éTÉ" })),
        names(yield* uploads.list({ search: "ΟΣ" })),
      ]).toStrictEqual([["Été.txt"], ["ΟΣΑ.txt"]]);
    }).pipe(Effect.provide(service(settingsOn())))
  );
});

describe("a page of uploads, searched, filtered and sorted", () => {
  /** Keeps four files a second apart: an image, two texts and a PDF, of different sizes. */
  const four = Effect.gen(function* () {
    const sent = yield* Effect.promise(async () => await translucentPng(4, 4));

    const kept = [
      yield* uploadBytes("Beach.png", sent),
      yield* Effect.andThen(TestClock.adjust(Duration.seconds(1)), upload("notes.txt", "hi")),
      yield* Effect.andThen(TestClock.adjust(Duration.seconds(1)), upload("a_100%.txt", "a")),
      yield* Effect.andThen(
        TestClock.adjust(Duration.seconds(1)),
        upload("beach-report.pdf", "%PDF-1.7\n", "x".repeat(200))
      ),
    ];

    return kept;
  });

  it.effect("selects by name whatever its case, by kind, and in each order", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;

      yield* four;

      expect({
        beach: names(yield* uploads.list({ search: "BEACH" })),
        file: names(yield* uploads.list({ kind: "file" })),
        image: names(yield* uploads.list({ kind: "image" })),
        name: names(yield* uploads.list({ sort: "name" })),
        newest: names(yield* uploads.list({})),
        oldest: names(yield* uploads.list({ sort: "oldest" })),
        percent: names(yield* uploads.list({ search: "%" })),
        text: names(yield* uploads.list({ kind: "text" })),
        textBeach: names(yield* uploads.list({ kind: "text", search: "beach" })),
        underscore: names(yield* uploads.list({ search: "_" })),
        video: names(yield* uploads.list({ kind: "video" })),
      }).toStrictEqual({
        beach: ["beach-report.pdf", "Beach.png"],
        file: ["beach-report.pdf"],
        image: ["Beach.png"],
        name: ["a_100.txt", "beach-report.pdf", "Beach.png", "notes.txt"],
        newest: ["beach-report.pdf", "a_100.txt", "notes.txt", "Beach.png"],
        oldest: ["Beach.png", "notes.txt", "a_100.txt", "beach-report.pdf"],
        percent: [],
        text: ["a_100.txt", "notes.txt"],
        textBeach: [],
        underscore: ["a_100.txt"],
        video: [],
      });
    }).pipe(Effect.provide(service(settingsOn())))
  );

  it.effect("orders the largest first", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;
      const kept = yield* four;
      const bySize = kept.toSorted((a, b) => b.size - a.size).map(({ name }) => name);

      expect(names(yield* uploads.list({ sort: "largest" }))).toStrictEqual(bySize);
      expect(new Set(kept.map(({ size }) => size)).size).toBe(4);
    }).pipe(Effect.provide(service(settingsOn())))
  );

  it.effect.each(["newest", "oldest", "largest", "name"] as const)(
    "pages through every upload in %s order, one at a time",
    (sort) =>
      Effect.gen(function* () {
        const uploads = yield* Uploads;

        yield* four;

        const whole = names(yield* uploads.list({ sort }));
        let page = yield* uploads.list({ limit: 1, sort });
        const paged = names(page);

        while (page.next !== null) {
          page = yield* uploads.list({ after: page.next, limit: 1, sort });
          paged.push(...names(page));
        }

        expect([paged, whole.length]).toStrictEqual([whole, 4]);
      }).pipe(Effect.provide(service(settingsOn())))
  );

  it.effect("is empty after a cursor another sort gave", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;

      yield* four;

      const byName = yield* uploads.list({ limit: 1, sort: "name" });

      expect(
        (yield* uploads.list({ after: byName.next ?? "", sort: "largest" })).uploads
      ).toStrictEqual([]);
    }).pipe(Effect.provide(service(settingsOn())))
  );
});

describe("the storage read", () => {
  it.effect("puts, reads and deletes a probe, and counts the uploads and their bytes", () => {
    const held = new Map<string, Uint8Array>();
    const keys: string[] = [];

    const watched = Layer.effect(
      UploadStore,
      UploadStore.pipe(
        Effect.map((memory) =>
          UploadStore.of({
            ...memory,
            put: (key, bytes) =>
              Effect.andThen(
                Effect.sync(() => keys.push(key)),
                memory.put(key, bytes)
              ),
          })
        )
      )
    ).pipe(Layer.provide(layerMemoryStore(held)));

    return Effect.gen(function* () {
      const uploads = yield* Uploads;

      yield* upload("a.txt", "hello");
      yield* upload("b.txt", "world!");

      const health = yield* uploads.storage;

      expect({ health, held: held.size, probe: keys.at(-1)?.startsWith("probe-") }).toStrictEqual({
        health: { probe: { _tag: "Reachable" }, store: "disk", totalBytes: 11, uploadCount: 2 },
        held: 2,
        probe: true,
      });
    }).pipe(Effect.provide(withStore(watched)));
  });

  it.effect("reports an unreachable store with its reason, and still counts the uploads", () => {
    let storeDown = false;

    const store = Layer.effect(
      UploadStore,
      UploadStore.pipe(
        Effect.map((memory) =>
          UploadStore.of({
            ...memory,
            put: (key, bytes) =>
              storeDown
                ? Effect.fail(new StoreUnavailable({ reason: "bucket not found" }))
                : memory.put(key, bytes),
          })
        )
      )
    ).pipe(Layer.provide(layerMemoryStore()));

    return Effect.gen(function* () {
      const uploads = yield* Uploads;

      yield* upload("a.txt", "hello");
      storeDown = true;

      expect(yield* uploads.storage).toStrictEqual({
        probe: { _tag: "Unreachable", reason: "Could not write: bucket not found" },
        store: "disk",
        totalBytes: 5,
        uploadCount: 1,
      });
    }).pipe(Effect.provide(withStore(store)));
  });

  it.effect("reports a store that does not answer as unreachable", () => {
    const store = Layer.effect(
      UploadStore,
      UploadStore.pipe(
        Effect.map((memory) => UploadStore.of({ ...memory, put: () => Effect.never }))
      )
    ).pipe(Layer.provide(layerMemoryStore()));

    return Effect.gen(function* () {
      const uploads = yield* Uploads;
      const reading = yield* Effect.forkChild(uploads.storage);

      yield* TestClock.adjust(Duration.seconds(10));

      expect((yield* Fiber.join(reading)).probe).toStrictEqual({
        _tag: "Unreachable",
        reason: "No answer within 10s.",
      });
    }).pipe(Effect.provide(withStore(store)));
  });

  it.effect("deletes a probe it wrote and could not read back in time", () => {
    const held = new Map<string, Uint8Array>();

    const store = Layer.effect(
      UploadStore,
      UploadStore.pipe(
        Effect.map((memory) => UploadStore.of({ ...memory, read: () => Effect.never }))
      )
    ).pipe(Layer.provide(layerMemoryStore(held)));

    return Effect.gen(function* () {
      const uploads = yield* Uploads;
      const reading = yield* Effect.forkChild(uploads.storage);

      yield* TestClock.adjust(Duration.seconds(10));

      expect([(yield* Fiber.join(reading)).probe, [...held.keys()]]).toStrictEqual([
        { _tag: "Unreachable", reason: "No answer within 10s." },
        [],
      ]);
    }).pipe(Effect.provide(withStore(store)));
  });

  it.effect("answers in time when the store answers neither the read nor the cleanup", () => {
    const store = Layer.effect(
      UploadStore,
      UploadStore.pipe(
        Effect.map((memory) =>
          UploadStore.of({ ...memory, delete: () => Effect.never, read: () => Effect.never })
        )
      )
    ).pipe(Layer.provide(layerMemoryStore()));

    return Effect.gen(function* () {
      const uploads = yield* Uploads;
      const reading = yield* Effect.forkChild(uploads.storage);

      yield* TestClock.adjust(Duration.seconds(10));

      yield* Effect.yieldNow;

      expect(reading.pollUnsafe()?._tag).toBe("Success");
    }).pipe(Effect.provide(withStore(store)));
  });

  it.effect("is refused while Uploads are off, naming what is unset", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;

      expect(yield* Effect.flip(uploads.storage)).toStrictEqual(
        new UploadsOff({ unsetCredentials: [], unsetOptions: ["publicUrl"] })
      );
    }).pipe(
      Effect.provide(service({ _tag: "Off", unsetCredentials: [], unsetOptions: ["publicUrl"] }))
    )
  );
});
