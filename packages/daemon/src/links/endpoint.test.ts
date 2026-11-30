import { describe, expect, it } from "@effect/vitest";
import { Authorization, DaemonApi } from "@iirc/api";
import type { LinkRead } from "@iirc/api";
import { Effect, Layer, Option, Redacted } from "effect";
import { HttpClientRequest, HttpServer } from "effect/http";
import { HttpApiMiddleware, HttpApiTest } from "effect/http-api";

import { LinksHandlers } from "../handlers.ts";
import { ApiKeys } from "../keys.ts";
import { SignIns } from "../sign-ins.ts";
import { LinkReader } from "./reader.ts";

const page: LinkRead = {
  description: null,
  image: null,
  kind: "page",
  link: "https://example.com/",
  site: null,
  title: "Example",
};

const handlers = LinksHandlers.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.succeed(LinkReader)({
        read: (link) => Effect.succeed(link === page.link ? page : { kind: "nothing" }),
      }),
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
  )
);

const presenting = (key: string | undefined) =>
  HttpApiMiddleware.layerClient(Authorization, ({ next, request }) =>
    next(key === undefined ? request : HttpClientRequest.bearerToken(request, key))
  );

const read = (link: string) =>
  Effect.gen(function* () {
    const client = yield* HttpApiTest.groups(DaemonApi, ["links"]);

    const [answer, response] = yield* client.links.read({
      query: { link },
      responseMode: "decoded-and-response",
    });

    return { answer, cache: response.headers["cache-control"] };
  });

describe("GET /links/read", () => {
  it.effect("answers the read, kept by the browser as long as the reader keeps it", () =>
    Effect.gen(function* () {
      const answers = yield* Effect.forEach([page.link, "https://example.com/gone"], read);

      expect(answers).toStrictEqual([
        { answer: page, cache: "private, max-age=3600" },
        { answer: { kind: "nothing" }, cache: "private, max-age=300" },
      ]);
    }).pipe(Effect.provide(Layer.mergeAll(handlers, HttpServer.layerServices, presenting("key"))))
  );

  it.effect("refuses a request that is not signed in", () =>
    Effect.gen(function* () {
      const refusals = yield* Effect.forEach([undefined, "wrong"], (key) =>
        read(page.link).pipe(
          Effect.flip,
          Effect.map((error) => error._tag),
          Effect.provide(presenting(key))
        )
      );

      expect(refusals).toStrictEqual(["Unauthorized", "Unauthorized"]);
    }).pipe(Effect.provide(Layer.merge(handlers, HttpServer.layerServices)))
  );
});
