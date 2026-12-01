import { SqliteClient } from "@effect/sql-sqlite-bun";
import { describe, expect, it } from "@effect/vitest";
import { Authorization, DaemonApi } from "@iirc/api";
import type { Settings } from "@iirc/uploads";
import { layerUploads } from "@iirc/uploads";
import { layerMemoryStore, layerSettings, settingsOn, translucentPng } from "@iirc/uploads/testing";
import { Effect, Layer, Option, Redacted, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpClientRequest, HttpServer } from "effect/http";
import { HttpApiMiddleware, HttpApiTest } from "effect/http-api";

import { UploadsHandlers } from "./handlers.ts";
import { ApiKeys } from "./keys.ts";
import { SignIns } from "./sign-ins.ts";

// A PNG's signature, which is all its type is read from. Its image cannot be read, so it is
// sent with images kept as sent.
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

const signedIn = HttpApiMiddleware.layerClient(Authorization, ({ next, request }) =>
  next(HttpClientRequest.bearerToken(request, "key"))
);

const unsigned = HttpApiMiddleware.layerClient(Authorization, ({ next, request }) => next(request));

/**
 * The uploads group over a fresh in-memory database, a `Map` for the store, and fixed
 * settings, with every request signed in with a key.
 * @param settings - The settings in force.
 * @param held - What the store holds.
 * @returns The Layer.
 */
const daemon = (settings: Settings, held = new Map<string, Uint8Array>()) =>
  UploadsHandlers.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerUploads.pipe(
          Layer.provide(
            Layer.mergeAll(
              layerMemoryStore(held),
              layerSettings(settings),
              SqliteClient.layer({ filename: ":memory:" }),
              SecureRandom.layerWebCrypto
            )
          )
        ),
        Layer.succeed(ApiKeys)({
          holding: () => Option.none(),
          verify: (presented) =>
            Effect.succeed(
              Redacted.value(presented) === "key"
                ? Option.some({ name: "test", sha256: "" })
                : Option.none()
            ),
        }),
        Layer.succeed(SignIns)({
          end: () => Effect.succeedNone,
          start: () => Effect.die("unused"),
          verify: () => Effect.succeedNone,
        })
      )
    ),
    Layer.orDie,
    Layer.merge(HttpServer.layerServices)
  );

const send = (name: string | undefined, bytes: Uint8Array) =>
  Effect.gen(function* () {
    const client = yield* HttpApiTest.groups(DaemonApi, ["uploads"]);

    return yield* client.uploads.upload({
      payload: Stream.make(bytes),
      query: name === undefined ? {} : { name },
    });
  });

describe("the uploads API", () => {
  it.effect("lists an upload sent as the raw body, and serves its file as the same bytes", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(DaemonApi, ["uploads"]);
      const kept = yield* send("../a b.png", png);

      expect(kept.link).toBe(`https://files.example/${kept.id}/a-b.png`);
      expect(kept).toMatchObject({ size: png.length, type: "image/png" });

      expect(yield* client.uploads.list({ query: {} })).toStrictEqual({
        next: null,
        uploads: [kept],
      });

      const file = yield* client.uploads.file({ params: { id: kept.id } });

      const served = yield* Stream.runCollect(file).pipe(
        Effect.map((chunks) => Uint8Array.from(chunks.flatMap((chunk) => [...chunk])))
      );

      expect(served).toStrictEqual(png);
    }).pipe(
      Effect.provide(
        Layer.merge(daemon(settingsOn({ images: { maxEdge: 2560, process: false } })), signedIn)
      )
    )
  );

  it.effect("serves an image's thumbnail, and finds none for a file that has none", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(DaemonApi, ["uploads"]);
      const sent = yield* Effect.promise(async () => await translucentPng(960, 480));
      const image = yield* send("a.png", sent);
      const text = yield* send("a.txt", new TextEncoder().encode("hello"));

      const thumbnail = yield* client.uploads.thumbnail({ params: { id: image.id } }).pipe(
        Effect.flatMap(Stream.runCollect),
        Effect.map((chunks) => Uint8Array.from(chunks.flatMap((chunk) => [...chunk])))
      );

      const size = yield* Effect.promise(async () => await new Bun.Image(thumbnail).metadata());

      expect(size).toStrictEqual({
        format: "webp",
        height: 240,
        width: 480,
      });
      expect(
        yield* Effect.flip(client.uploads.thumbnail({ params: { id: text.id } }))
      ).toMatchObject({ _tag: "UnknownUpload" });
    }).pipe(Effect.provide(Layer.merge(daemon(settingsOn()), signedIn)))
  );

  const held = new Map<string, Uint8Array>();

  it.effect("refuses an upload over the limit, leaving no row and nothing in the store", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(DaemonApi, ["uploads"]);
      const refused = yield* Effect.flip(send("a.png", png));

      expect(refused).toMatchObject({ _tag: "UploadTooLarge", maxSize: png.length - 1 });
      expect(yield* client.uploads.list({ query: {} })).toStrictEqual({ next: null, uploads: [] });
      expect([...held.keys()]).toStrictEqual([]);
    }).pipe(
      Effect.provide(Layer.merge(daemon(settingsOn({ maxSize: png.length - 1 }), held), signedIn))
    )
  );

  it.effect("refuses an upload while uploads are off, naming what is unset", () =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(send("a.png", png))).toMatchObject({
        _tag: "UploadsOff",
        unsetOptions: ["uploads.publicUrl"],
      });
    }).pipe(
      Effect.provide(
        Layer.merge(daemon({ _tag: "Off", unsetOptions: ["uploads.publicUrl"] }), signedIn)
      )
    )
  );

  it.effect("refuses a request that is not signed in", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(DaemonApi, ["uploads"]);

      const outcome = yield* client.uploads.list({ query: {} }).pipe(
        Effect.match({
          onFailure: (error) => error._tag,
          onSuccess: () => "listed",
        })
      );

      expect(outcome).toBe("Unauthorized");
    }).pipe(Effect.provide(Layer.merge(daemon(settingsOn()), unsigned)))
  );
});
