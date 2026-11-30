/**
 * The resolver: a link in, its Preview or nothing out. A link's Preview is worked out by the
 * link rules the first time a Message that holds it is drawn, and kept by link for as long
 * as the page is open, so a link shown again is not worked out again.
 *
 * A rule that shows at once makes no request. One that reads asks its site for one JSON
 * answer, straight from the browser, and the Preview appears once that answer is decoded. A
 * link the rules leave to the Daemon is read by the Daemon, and its answer becomes a Preview:
 * a page its words, with its image where it names one; media that media; and a plain text
 * its first lines. When that answer ends at another address than was asked, the rules run
 * once more on that address, and a rule that matches it takes over. A read that fails in any
 * way, or answers nothing, has no Preview, and nothing outside can tell that apart from a
 * Preview still being worked out.
 *
 * @packageDocumentation
 */
import { useAtomValue } from "@effect/atom-react";
import type { LinkRead } from "@iirc/api";
import { planOf } from "@iirc/link-rules";
import type { Media, Plan, Preview, Words } from "@iirc/link-rules";
import { Effect, Option, Result } from "effect";
import type { Types } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse, Url } from "effect/http";
import { AsyncResult, Atom } from "effect/reactivity";

import { DaemonClient } from "../app/daemon-client.ts";
import { runtime } from "../app/runtime.ts";

/** The resolver's answer: a Preview, or none. */
type Resolved = Effect.Effect<Option.Option<Preview>, never, HttpClient.HttpClient>;

/**
 * An address, parsed.
 * @param link - The address.
 * @returns It, or nothing when it is not one.
 */
const parse = (link: string): URL | undefined => Result.getOrUndefined(Url.fromString(link));

/**
 * An address the page loads media from: one over `https`, since the page's policy loads
 * media from no other.
 * @param link - The address.
 * @returns It, parsed, or nothing.
 */
const secure = (link: string): URL | undefined => {
  const parsed = parse(link);

  return parsed?.protocol === "https:" ? parsed : undefined;
};

/** The media types of images that move. */
const moving: ReadonlySet<string> = new Set(["image/apng", "image/gif"]);

/**
 * The media the Daemon told by its type.
 * @param read - What it read.
 * @returns The media.
 */
const mediaOf = (read: Extract<LinkRead, { readonly kind: "media" }>): Media => {
  switch (read.media) {
    case "image": {
      const essence = read.type.split(";")[0]?.trim().toLowerCase() ?? "";

      return { _tag: "Image", animated: moving.has(essence), src: read.link };
    }

    case "video": {
      return { _tag: "Video", src: read.link };
    }

    case "audio": {
      return { _tag: "Sound", src: read.link };
    }

    default: {
      return read.media satisfies never;
    }
  }
};

/**
 * Words with only what is said.
 * @param title - The title.
 * @param description - The description, if any.
 * @param site - The site's name, if any.
 * @returns The words.
 */
const wordsOf = (title: string, description: string | null, site: string | null): Words => {
  const words: Types.Mutable<Words> = { title };

  if (description !== null) {
    words.description = description;
  }

  if (site !== null && site !== title) {
    words.site = site;
  }

  return words;
};

/**
 * Whether an image moves, as the link rules tell from its address, since nothing reads its
 * bytes.
 * @param image - The image's address.
 * @returns Whether it moves.
 */
const moves = (image: URL): boolean => {
  const plan = planOf(image.href);

  return (
    plan._tag === "Show" && plan.preview.media?._tag === "Image" && plan.preview.media.animated
  );
};

/**
 * The Preview of a page: its words, under its image where it names one the page may load.
 * Its words take its site's name, or else its host, as their title where it states none.
 * @param read - What the Daemon read of it.
 * @returns The Preview, or none when it says nothing that can be shown.
 */
const pageOf = (read: Extract<LinkRead, { readonly kind: "page" }>): Option.Option<Preview> => {
  const image = read.image === null ? undefined : secure(read.image.link);

  if (
    image === undefined &&
    read.title === null &&
    read.description === null &&
    read.site === null
  ) {
    return Option.none();
  }

  const title = read.title ?? read.site ?? parse(read.link)?.hostname ?? read.link;
  const words = wordsOf(title, read.description, read.site);

  return Option.some(
    image === undefined
      ? { link: read.link, words }
      : {
          link: read.link,
          media: { _tag: "Image", animated: moves(image), src: image.href },
          words,
        }
  );
};

/**
 * The Preview of a plain text: its first lines, under the name of its file and its host.
 * @param read - What the Daemon read of it.
 * @returns The Preview.
 */
const textOf = (read: Extract<LinkRead, { readonly kind: "text" }>): Preview => {
  const parsed = parse(read.link);
  const path = parsed?.pathname ?? "";
  const file = path.slice(path.lastIndexOf("/") + 1);
  const host = parsed?.hostname ?? null;

  return {
    link: read.link,
    words: wordsOf(file === "" ? (host ?? read.link) : file, read.lines, host),
  };
};

/**
 * The Preview of what the Daemon read: a page its words and image, media that media, where
 * the page may load it from, and a plain text its first lines.
 * @param read - What it read.
 * @returns The Preview, or none.
 */
const previewOf = (read: LinkRead): Option.Option<Preview> => {
  switch (read.kind) {
    case "page": {
      return pageOf(read);
    }

    case "media": {
      return secure(read.link) === undefined
        ? Option.none()
        : Option.some({ link: read.link, media: mediaOf(read) });
    }

    case "text": {
      return Option.some(textOf(read));
    }

    case "nothing": {
      return Option.none();
    }

    default: {
      return read satisfies never;
    }
  }
};

/**
 * Carries out a plan that needs no Daemon: shows its Preview, or reads its site's answer
 * from the browser.
 * @param plan - The plan.
 * @returns Its Preview, or none.
 */
const inBrowser = (plan: Exclude<Plan, { readonly _tag: "Ask" }>): Resolved => {
  switch (plan._tag) {
    case "Show": {
      return Effect.succeedSome(plan.preview);
    }

    case "Read": {
      return HttpClient.get(plan.address).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(plan.answer)),
        Effect.option,
        // A trace header would make the browser ask the site before reading, which YouTube's
        // oEmbed refuses, so the read carries none.
        Effect.provideService(HttpClient.TracerPropagationEnabled, false)
      );
    }

    default: {
      return plan satisfies never;
    }
  }
};

/**
 * Asks the Daemon to read a link, and makes a Preview of its answer. Where the answer ended
 * at another address, the rules run on that address, and a rule that matches takes over;
 * it never asks the Daemon again, so the rules run once more at most.
 * @param link - The link to ask for.
 * @returns Its Preview, or none.
 */
const asked = (link: string) =>
  Effect.gen(function* () {
    const client = yield* DaemonClient;
    const read = yield* client.links.read({ query: { link } }).pipe(Effect.option);

    if (Option.isNone(read) || read.value.kind === "nothing") {
      return Option.none<Preview>();
    }

    const again = read.value.link === link ? undefined : planOf(read.value.link);

    return again === undefined || again._tag === "Ask"
      ? previewOf(read.value)
      : yield* inBrowser(again);
  });

/**
 * The Preview of a link, worked out by its plan.
 * @param link - The link, as a Message holds it.
 * @returns Its Preview, or none.
 */
export const resolve = (
  link: string
): Effect.Effect<Option.Option<Preview>, never, HttpClient.HttpClient | DaemonClient> => {
  const plan = planOf(link);

  return plan._tag === "Ask" ? asked(plan.link) : inBrowser(plan);
};

/**
 * The Preview of a link, by the link, while it is worked out and once it is. It runs where
 * every atom that reaches the Daemon runs, and reads a site's answer with the browser's own
 * `fetch`, which sends no cookie to another origin, and the page's policy sends no referrer.
 */
const previewFor = Atom.family((link: string) =>
  runtime.atom(resolve(link).pipe(Effect.provide(FetchHttpClient.layer))).pipe(Atom.keepAlive)
);

/**
 * The Preview of a link.
 * @param link - The link, as a Message holds it.
 * @returns Its Preview, or nothing while it is worked out or when it has none.
 */
export const usePreview = (link: string): Preview | undefined =>
  Option.getOrUndefined(Option.flatten(AsyncResult.value(useAtomValue(previewFor(link)))));
