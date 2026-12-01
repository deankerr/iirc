/**
 * The link listener: a second HTTP server, never a route of the API, which serves each
 * Upload's file at its link and does nothing else. It is bound at `listen` while Uploads
 * are on and that is set, rebound when it changes, and closed when either stops being so,
 * all derived from the settings in force as they change.
 *
 * It answers `GET` and `HEAD` of `/<id>/<name>`, by the id alone, and everything else with
 * 404. It reads no cookie and no key, ignores the host a request names, and offers no
 * listing or index. Every answer carries headers that stop what it serves from acting in a
 * reader's browser.
 *
 * @packageDocumentation
 */
import { BunHttpServer } from "@effect/platform-bun";
import { Duration, Effect, Exit, Layer, Option, Ref, Schema, Scope, Stream } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

import { UploadId } from "./contract.ts";
import { maxNameLength } from "./names.ts";
import { safety } from "./serving.ts";
import { UploadSettings } from "./settings.ts";
import { Uploads } from "./uploads.ts";

/**
 * A plain answer with no Upload in it.
 * @param status - Its status.
 * @param text - Its body.
 * @param cache - Its `Cache-Control`.
 * @returns The response.
 */
const plain = (status: number, text: string, cache: string) =>
  HttpServerResponse.text(text, {
    contentType: "text/plain; charset=utf-8",
    headers: { ...safety, "cache-control": cache, "content-disposition": "inline" },
    status,
  });

const notFound = plain(404, "Not found\n", "no-cache");

const unavailable = plain(503, "Storage is unavailable\n", "no-store");

// Every path that is not a link, for each method a request can name.
const elsewhere = "/*";

/**
 * What the link listener answers. A link's id and name are taken as any text, so one that
 * does not parse is answered 404 by the handler, never 400 by the decoder. A `HEAD` is
 * routed to its `GET`. The headers are those a link reads, declared so a client can send
 * them.
 */
export class LinkApi extends HttpApi.make("links").add(
  HttpApiGroup.make("link").add(
    HttpApiEndpoint.get("file", "/:id/:name", {
      headers: {
        "if-none-match": Schema.optionalKey(Schema.String),
        "if-range": Schema.optionalKey(Schema.String),
        range: Schema.optionalKey(Schema.String),
      },
      params: { id: Schema.String, name: Schema.String },
      success: HttpApiSchema.StreamUint8Array({ contentType: "application/octet-stream" }),
    }),
    HttpApiEndpoint.get("get", elsewhere),
    HttpApiEndpoint.post("post", elsewhere),
    HttpApiEndpoint.put("put", elsewhere),
    HttpApiEndpoint.patch("patch", elsewhere),
    HttpApiEndpoint.delete("delete", elsewhere),
    HttpApiEndpoint.options("options", elsewhere)
  )
) {}

/**
 * How a link is routed: a name may be as long as a safe name is, each code point four bytes
 * of UTF-8 at most, and each byte three characters once percent-encoded, which passes the
 * router's default limit of 100 characters a parameter.
 */
export const layerLinkRouting = Layer.succeed(HttpRouter.RouterConfig)({
  maxParamLength: maxNameLength * 4 * 3,
});

const decodeId = Schema.decodeUnknownOption(UploadId);

const nothing = () => Effect.succeed(notFound);

/** The link listener's handlers, which need only `Uploads`. */
export const LinkHandlers = HttpApiBuilder.group(
  LinkApi,
  "link",
  Effect.fn(function* (handlers) {
    const uploads = yield* Uploads;

    return handlers
      .handle("file", ({ params, request }) =>
        Option.match(decodeId(params.id), {
          onNone: nothing,
          onSome: (id) =>
            uploads.serve(id, "file", request.headers).pipe(
              Effect.catchTags({
                StorageUnavailable: () => Effect.succeed(unavailable),
                UnknownUpload: nothing,
              })
            ),
        })
      )
      .handle("get", nothing)
      .handle("post", nothing)
      .handle("put", nothing)
      .handle("patch", nothing)
      .handle("delete", nothing)
      .handle("options", nothing);
  })
);

/**
 * The host and port of a listen address, the brackets of an IPv6 host removed.
 * @param address - The address, as `host:port`.
 * @returns Where to bind.
 */
const hostAndPort = (address: string) => {
  const colon = address.lastIndexOf(":");
  const host = address.slice(0, colon);

  return {
    hostname: host.startsWith("[") ? host.slice(1, -1) : host,
    port: Number(address.slice(colon + 1)),
  };
};

/** How long closing a binding waits for answers in flight before it cuts them. */
const gracefulShutdownTimeout = Duration.millis(500);

/**
 * The link listener, following the settings in force for as long as the Layer lives. A
 * binding that fails, such as an address already in use, is logged, and the listener stays
 * closed until the settings change again.
 */
export const layerLinkListener: Layer.Layer<never, never, Uploads | UploadSettings> =
  Layer.effectDiscard(
    Effect.gen(function* () {
      const settings = yield* UploadSettings;

      // Any method and path a route of the API does not take, such as `TRACE`, is not found.
      const answer = yield* HttpRouter.toHttpEffect(
        HttpApiBuilder.layer(LinkApi).pipe(
          Layer.provide(LinkHandlers),
          Layer.provide(BunHttpServer.layerHttpServices)
        )
      ).pipe(
        Effect.provide(layerLinkRouting),
        Effect.map(Effect.catchCause(() => Effect.succeed(notFound)))
      );

      // Where it should be bound, from the settings in force and each change of them.
      const addresses = Stream.concat(Stream.fromEffect(settings.current), settings.changes).pipe(
        Stream.map((now) => (now._tag === "On" ? Option.getOrUndefined(now.listen) : undefined)),
        Stream.changes
      );

      // The binding's Scope, while it is bound.
      const bound = yield* Ref.make(Option.none<Scope.Closeable>());

      const unbind = Ref.getAndSet(bound, Option.none()).pipe(
        Effect.flatMap((closing) =>
          Option.isSome(closing) ? Scope.close(closing.value, Exit.void) : Effect.void
        )
      );

      const serveAt = (address: string) =>
        Effect.gen(function* () {
          const server = yield* BunHttpServer.make({
            ...hostAndPort(address),
            gracefulShutdownTimeout,
          });

          yield* server.serve(answer);
          yield* Effect.logInfo("Serving upload links").pipe(
            Effect.annotateLogs({ listen: address })
          );
        });

      // Each change closes the binding before it, so a rebind to the same port finds it free.
      const follow = (address: string | undefined) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            yield* unbind;

            if (address === undefined) {
              return;
            }

            const scope = yield* Scope.make();
            const exit = yield* Effect.exit(serveAt(address).pipe(Scope.provide(scope)));

            if (Exit.isSuccess(exit)) {
              yield* Ref.set(bound, Option.some(scope));
            } else {
              yield* Scope.close(scope, exit);
              yield* Effect.logError("Could not serve upload links", exit.cause).pipe(
                Effect.annotateLogs({ listen: address })
              );
            }
          })
        );

      yield* Effect.addFinalizer(() => unbind);
      yield* addresses.pipe(Stream.runForEach(follow), Effect.forkScoped);
    })
  );
