import { describe, expect, it } from "@effect/vitest";
import { Authorization, DaemonApi, signInCookie } from "@iirc/api";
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
        verify: (presented) =>
          Effect.succeed(
            Redacted.value(presented) === "sign-in" ? Option.some("test") : Option.none()
          ),
      })
    )
  )
);

/** How a request is signed in: a key, a browser's sign-in from an origin, or not at all. */
type Presented =
  | { readonly key: string }
  | {
      readonly signIn: string;
      readonly site: "same-origin" | "same-site";
      readonly key?: string;
    }
  | undefined;

const presenting = (presented: Presented) =>
  HttpApiMiddleware.layerClient(Authorization, ({ next, request }) => {
    if (presented === undefined) {
      return next(request);
    }

    return next(
      "signIn" in presented
        ? HttpClientRequest.setHeaders(request, {
            cookie: `${signInCookie}=${presented.signIn}`,
            "sec-fetch-site": presented.site,
            ...(presented.key !== undefined && { authorization: `Bearer ${presented.key}` }),
          })
        : HttpClientRequest.bearerToken(request, presented.key)
    );
  });

const read = (link: string) =>
  Effect.gen(function* () {
    const client = yield* HttpApiTest.groups(DaemonApi, ["links"]);

    const [answer, response] = yield* client.links.read({
      query: { link },
      responseMode: "decoded-and-response",
    });

    return { answer, cache: response.headers["cache-control"] };
  });

/**
 * Reads a link as one caller, and tells how it went.
 * @param presented - How the caller is signed in.
 * @returns The kind of answer, or the error's tag.
 */
const outcome = (presented: Presented) =>
  read("https://example.com/").pipe(
    Effect.match({
      onFailure: (error) => error._tag,
      onSuccess: ({ answer }) => answer.kind,
    }),
    Effect.provide(presenting(presented))
  );

describe("GET /links/read", () => {
  it.effect("answers the read, kept by the browser as long as the reader keeps it", () =>
    Effect.gen(function* () {
      const answers = yield* Effect.forEach([page.link, "https://example.com/gone"], read);

      expect(answers).toStrictEqual([
        { answer: page, cache: "private, max-age=3600" },
        { answer: { kind: "nothing" }, cache: "private, max-age=300" },
      ]);
    }).pipe(
      Effect.provide(Layer.mergeAll(handlers, HttpServer.layerServices, presenting({ key: "key" })))
    )
  );

  it.effect("refuses a request that is not signed in", () =>
    Effect.gen(function* () {
      const refusals = yield* Effect.forEach([undefined, { key: "wrong" }], (presented) =>
        read(page.link).pipe(
          Effect.flip,
          Effect.map((error) => error._tag),
          Effect.provide(presenting(presented))
        )
      );

      expect(refusals).toStrictEqual(["Unauthorized", "Unauthorized"]);
    }).pipe(Effect.provide(Layer.merge(handlers, HttpServer.layerServices)))
  );

  it.effect(
    "takes a browser's sign-in only from the Daemon's own origin, and a key from anywhere",
    () =>
      Effect.gen(function* () {
        const outcomes = yield* Effect.forEach(
          // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` takes the list first and has no `thisArg`.
          [
            { key: "key" },
            { signIn: "sign-in", site: "same-origin" },
            { signIn: "sign-in", site: "same-site" },
            { key: "wrong", signIn: "sign-in", site: "same-site" },
            { key: "key", signIn: "sign-in", site: "same-site" },
          ] as const,
          (each) => outcome(each)
        );

        expect(outcomes).toStrictEqual(["page", "page", "CrossOrigin", "CrossOrigin", "page"]);
      }).pipe(Effect.provide(Layer.merge(handlers, HttpServer.layerServices)))
  );
});
