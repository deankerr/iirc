import { SqliteClient } from "@effect/sql-sqlite-bun";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpServer } from "effect/http";
import type { HttpClientResponse } from "effect/http";
import { HttpApiTest } from "effect/http-api";

import { LinkApi, LinkHandlers, layerLinkRouting } from "./link-listener.ts";
import { maxNameLength } from "./names.ts";
import { layerUploads } from "./service.ts";
import { safety } from "./serving.ts";
import { StoreUnavailable, UploadStore } from "./store.ts";
import { layerMemoryStore, layerSettings, settingsOn } from "./testing.ts";
import { Uploads } from "./uploads.ts";

// Whether the store fails every read, as one that cannot be reached does.
let storeDown = false;

const store = Layer.effect(
  UploadStore,
  UploadStore.pipe(
    Effect.map((memory) =>
      UploadStore.of({
        ...memory,
        read: (key, range) =>
          storeDown
            ? Effect.fail(new StoreUnavailable({ reason: "down" }))
            : memory.read(key, range),
      })
    )
  )
).pipe(Layer.provide(layerMemoryStore()));

const uploads = layerUploads.pipe(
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

const listener = Layer.mergeAll(
  LinkHandlers.pipe(Layer.provideMerge(uploads)),
  HttpServer.layerServices,
  layerLinkRouting
);

/** Keeps `hello world` as `notes.txt`, and answers its id and name. */
const kept = Uploads.pipe(
  Effect.flatMap((service) =>
    service.upload(Stream.make(new TextEncoder().encode("hello world")), Option.some("notes.txt"))
  )
);

/**
 * What a response says.
 * @param response - The response.
 * @returns Its status, its body as text, and the headers named.
 */
const seen = (response: HttpClientResponse.HttpClientResponse, ...names: readonly string[]) =>
  response.text.pipe(
    Effect.map((body) => ({
      body,
      headers: Object.fromEntries(names.map((name) => [name, response.headers[name]])),
      status: response.status,
    }))
  );

describe("the link listener", () => {
  it.effect("answers a link with its bytes, a range of them, or that they are unchanged", () =>
    Effect.gen(function* () {
      const { id, name } = yield* kept;
      const client = yield* HttpApiTest.groups(LinkApi, ["link"]);

      const open = (headers: Record<string, string>) =>
        client.link
          .file({ headers, params: { id, name }, responseMode: "response-only" })
          .pipe(Effect.flatMap((response) => seen(response, "content-range", "etag")));

      expect(
        yield* Effect.all([
          open({}),
          open({ range: "bytes=6-" }),
          open({ "if-none-match": `"${id}"` }),
        ])
      ).toStrictEqual([
        {
          body: "hello world",
          headers: { "content-range": undefined, etag: `"${id}"` },
          status: 200,
        },
        {
          body: "world",
          headers: { "content-range": "bytes 6-10/11", etag: `"${id}"` },
          status: 206,
        },
        { body: "", headers: { "content-range": undefined, etag: `"${id}"` }, status: 304 },
      ]);
    }).pipe(Effect.provide(listener))
  );

  it.effect("opens a link whose name is as long as a name may be, in letters outside ASCII", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;
      const client = yield* HttpApiTest.groups(LinkApi, ["link"]);

      // Each of these letters is four bytes, so twelve characters once percent-encoded.
      const { id, name } = yield* uploads.upload(
        Stream.make(new TextEncoder().encode("hello world")),
        Option.some(`${"𝒜".repeat(maxNameLength)}.txt`)
      );

      const response = yield* client.link.file({
        headers: {},
        params: { id, name },
        responseMode: "response-only",
      });

      expect(yield* seen(response)).toStrictEqual({
        body: "hello world",
        headers: {},
        status: 200,
      });
    }).pipe(Effect.provide(listener))
  );

  it.effect("carries the safety headers on a link and on what is not one", () =>
    Effect.gen(function* () {
      const { id, name } = yield* kept;
      const client = yield* HttpApiTest.groups(LinkApi, ["link"]);
      const names = Object.keys(safety);

      const answers = yield* Effect.all([
        client.link.file({ headers: {}, params: { id, name }, responseMode: "response-only" }),
        client.link.get({ responseMode: "response-only" }),
      ]);

      const headers = yield* Effect.all(
        answers.map((response) => seen(response, ...names).pipe(Effect.map((each) => each.headers)))
      );

      expect(headers).toStrictEqual([safety, safety]);
    }).pipe(Effect.provide(listener))
  );

  it.effect("answers anything but a link 404", () =>
    Effect.gen(function* () {
      const { id, name } = yield* kept;
      const client = yield* HttpApiTest.groups(LinkApi, ["link"]);

      const under = yield* HttpApiTest.groups(LinkApi, ["link"], {
        baseUrl: "http://localhost:3000/api",
      });

      const asked = { responseMode: "response-only" } as const;

      const answers = yield* Effect.all([
        client.link.file({ ...asked, headers: {}, params: { id: "not-an-id", name } }),
        client.link.file({ ...asked, headers: {}, params: { id: "0000000000000000", name } }),
        under.link.file({ ...asked, headers: {}, params: { id, name } }),
        client.link.get(asked),
        client.link.post(asked),
        client.link.put(asked),
        client.link.patch(asked),
        client.link.delete(asked),
        client.link.options(asked),
      ]);

      expect(answers.map(({ status }) => status)).toStrictEqual(
        Array.from({ length: 9 }, () => 404)
      );
    }).pipe(Effect.provide(listener))
  );

  it.effect("opens a link shared before a rename, and answers 404 once it is deleted", () =>
    Effect.gen(function* () {
      const uploads = yield* Uploads;
      const { id, name } = yield* kept;
      const client = yield* HttpApiTest.groups(LinkApi, ["link"]);

      const open = (at: string) =>
        client.link
          .file({ headers: {}, params: { id, name: at }, responseMode: "response-only" })
          .pipe(Effect.map(({ status }) => status));

      const renamed = yield* uploads.rename(id, "renamed.txt");
      const afterRename = yield* Effect.all([open(name), open(renamed.name)]);

      yield* uploads.delete(id);

      expect([renamed.name, afterRename, yield* open(name)]).toStrictEqual([
        "renamed.txt",
        [200, 200],
        404,
      ]);
    }).pipe(Effect.provide(listener))
  );

  it.effect("answers 503 while the store cannot be read", () =>
    Effect.gen(function* () {
      const { id, name } = yield* kept;
      const client = yield* HttpApiTest.groups(LinkApi, ["link"]);

      storeDown = true;

      const response = yield* client.link
        .file({ headers: {}, params: { id, name }, responseMode: "response-only" })
        .pipe(Effect.ensuring(Effect.sync(() => (storeDown = false))));

      expect(response.status).toBe(503);
    }).pipe(Effect.provide(listener))
  );
});
