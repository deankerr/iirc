/**
 * A Daemon that answers the Uploads view from a scene rather than a network, for its tests
 * and its development page: it lists the Uploads it holds a page at a time, renames and
 * deletes them, and says what the storage is, or fails or never answers where the scene
 * says to. It notes each request it is asked, with its query, so a test can see what was
 * asked.
 *
 * @packageDocumentation
 */
import { Authorization, DaemonApi, StorageHealth, Upload, UploadPage } from "@iirc/api";
import { Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";

import { DaemonClient } from "../app/daemon-client.ts";

/**
 * How the stand-in answers a read: as it holds, with a failure, never, or never for a page
 * after the first.
 */
type Answering = "Answers" | "Fails" | "Stalls" | "StallsMore";

/** What the stand-in Daemon holds, and how it answers. */
export interface Scene {
  /** The Uploads it lists, in the order it lists them. */
  readonly uploads: readonly Upload[];
  /** How many Uploads a page holds. */
  readonly pageSize: number;
  /** How it answers a list request. */
  readonly list: Answering;
  /** The storage it reports, or the options unset while Uploads are off. */
  readonly storage: StorageHealth | { readonly unsetOptions: readonly string[] };
}

/** A Daemon the stand-in plays, as a test or the development page drives it. */
export interface StandIn {
  /** Each request asked, as its method, path, and query, such as `GET /api/uploads?sort=name`. */
  readonly asked: readonly string[];
  /** The client of it, for the runtime's layer. */
  readonly layer: Layer.Layer<DaemonClient>;
  /**
   * Changes how it answers a list request from now.
   * @param to - How.
   */
  readonly listing: (to: Answering) => void;
  /** Leaves every rename and delete from now unanswered. */
  readonly holdWrites: () => void;
}

const encodePage = Schema.encodeSync(UploadPage);
const encodeUpload = Schema.encodeSync(Upload);
const encodeHealth = Schema.encodeSync(StorageHealth);

/**
 * Answers a request.
 * @param request - What was asked.
 * @param response - The answer.
 * @returns It, as the client reads it.
 */
const answered = (request: Parameters<typeof HttpClientResponse.fromWeb>[0], response: Response) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, response));

/**
 * A stand-in Daemon, holding a scene of its own, which its renames and deletes change.
 * @param scene - What it holds, and how it answers.
 * @returns It.
 */
export const standIn = (scene: Scene): StandIn => {
  const asked: string[] = [];
  let held = [...scene.uploads];
  let listing = scene.list;
  let writesHeld = false;

  const network = HttpClient.make((request, url) => {
    asked.push(`${request.method} ${url.pathname}${url.search}`);

    const id = url.pathname.split("/").at(3);

    if (url.pathname === "/api/uploads" && request.method === "GET") {
      const after = url.searchParams.get("after");

      if (listing === "Stalls" || (listing === "StallsMore" && after !== null)) {
        return Effect.never;
      }

      if (listing === "Fails") {
        return answered(request, Response.json(null, { status: 500 }));
      }

      // As the Daemon's does, a cursor names the last Upload of its page, so a page read
      // again after a delete can end on another Upload, and the next begin elsewhere. By
      // name, a rename can move an Upload to another page.
      const byName = url.searchParams.get("sort") === "name";
      const listed = byName ? held.toSorted((a, b) => a.name.localeCompare(b.name)) : held;
      const order = (byName ? listed : scene.uploads).map((one): string => one.id);
      const from = after === null ? -1 : order.indexOf(after);
      const rest = listed.filter((one) => order.indexOf(one.id) > from);
      const uploads = rest.slice(0, scene.pageSize);
      const last = uploads.at(-1);

      return answered(
        request,
        Response.json(
          encodePage({
            next: rest.length > scene.pageSize && last !== undefined ? last.id : null,
            uploads,
          })
        )
      );
    }

    if (url.pathname === "/api/uploads/storage") {
      return "unsetOptions" in scene.storage
        ? answered(
            request,
            Response.json(
              { _tag: "UploadsOff", unsetOptions: scene.storage.unsetOptions },
              { status: 409 }
            )
          )
        : answered(request, Response.json(encodeHealth(scene.storage)));
    }

    const found = held.find((one) => one.id === id);

    if (found === undefined) {
      return answered(request, Response.json({ _tag: "UnknownUpload" }, { status: 404 }));
    }

    if (writesHeld) {
      return Effect.never;
    }

    if (request.method === "DELETE") {
      held = held.filter((one) => one !== found);

      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))
      );
    }

    if (request.method === "PATCH" && request.body._tag === "Uint8Array") {
      const { name } = Schema.decodeUnknownSync(Schema.Struct({ name: Schema.String }))(
        JSON.parse(new TextDecoder().decode(request.body.body))
      );

      const renamed = Schema.decodeSync(Upload)({ ...encodeUpload(found), name });

      held = held.map((one) => (one === found ? renamed : one));

      return answered(request, Response.json(encodeUpload(renamed)));
    }

    return answered(request, Response.json(null, { status: 404 }));
  });

  // A browser presents its sign-in in a cookie, so the client side of the check adds nothing.
  const signedIn = HttpApiMiddleware.layerClient(Authorization, ({ next, request }) =>
    next(request)
  );

  return {
    asked,
    holdWrites: () => {
      writesHeld = true;
    },
    layer: Layer.effect(DaemonClient, HttpApiClient.make(DaemonApi)).pipe(
      Layer.provide(signedIn),
      Layer.provide(Layer.succeed(HttpClient.HttpClient, network))
    ),
    listing: (to) => {
      listing = to;
    },
  };
};

/**
 * The list requests a stand-in was asked, as their query strings.
 * @param daemon - The stand-in.
 * @returns Each, such as `?sort=name`, or an empty string for none.
 */
export const listsAsked = (daemon: StandIn): readonly string[] =>
  daemon.asked.flatMap((one) =>
    one.startsWith("GET /api/uploads?") || one === "GET /api/uploads"
      ? [one.slice("GET /api/uploads".length)]
      : []
  );
