/**
 * The link rules: what a link is, decided from its address alone, as a plan. A rule either
 * shows a Preview at once, or leaves the link to the Daemon to read. The first rule that
 * matches decides, and a link no rule matches is asked of the Daemon as it is.
 *
 * Each site's accommodation is one rule, with the reason for it beside it.
 *
 * @packageDocumentation
 */
import { Result } from "effect";
import { Url } from "effect/http";

import type { Media, Preview } from "./preview.ts";

/**
 * What to do for a link: `Show` a Preview now, with no request; or `Ask` the Daemon to read
 * a link, which may be another than the one given.
 */
export type Plan =
  | { readonly _tag: "Show"; readonly preview: Preview }
  | { readonly _tag: "Ask"; readonly link: string };

/** A rule: a name, and the plan for a link it matches, or nothing for one it does not. */
interface Rule {
  readonly name: string;
  readonly plan: (link: URL) => Plan | undefined;
}

/** The schemes of the web, which a site's own rule matches alone. */
const web: ReadonlySet<string> = new Set(["http:", "https:"]);

/**
 * A link's media, shown at once with no words.
 * @param link - The link.
 * @param media - Its media.
 * @returns The plan.
 */
const show = (link: URL, media: Media): Plan => ({
  _tag: "Show",
  preview: { link: link.href, media },
});

/**
 * The extensions that make a path a piece of media a browser shows, by what it is.
 *
 * Effect's `Mime` knows neither `m4v` nor `flac`, and names types no browser plays, such as
 * TIFF, so the browser's own list is written here.
 */
const extensions: ReadonlyMap<string, "Image" | "Video" | "Sound"> = new Map([
  ...["apng", "avif", "bmp", "gif", "jpeg", "jpg", "png", "svg", "webp"].map(
    (extension) => [extension, "Image"] as const
  ),
  ...["m4v", "mov", "mp4", "ogv", "webm"].map((extension) => [extension, "Video"] as const),
  ...["aac", "flac", "m4a", "mp3", "oga", "ogg", "opus", "wav"].map(
    (extension) => [extension, "Sound"] as const
  ),
]);

/**
 * The image extensions that move. A WebP or an AVIF may move too, which only its bytes say,
 * and nothing reads them, so one is taken as still.
 */
const animated: ReadonlySet<string> = new Set(["apng", "gif"]);

/**
 * A path ending in a known media extension, on any host, is that media. Only over `https`:
 * the page loads media from `https` hosts alone, so an `http` one is left to the Daemon.
 */
const mediaExtension: Rule = {
  name: "media extension",
  plan: (link) => {
    const name = link.pathname.slice(link.pathname.lastIndexOf("/") + 1);
    const dot = name.lastIndexOf(".");
    const extension = dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
    const kind = link.protocol === "https:" ? extensions.get(extension) : undefined;

    if (kind === "Image") {
      return show(link, { _tag: "Image", animated: animated.has(extension), src: link.href });
    }

    return kind === undefined ? undefined : show(link, { _tag: kind, src: link.href });
  },
};

/**
 * X's image host names a format in the query, not the path, as
 * `/media/<id>?format=jpg&name=small`, so its `/media/` addresses are images by their path.
 * Its GIFs are served as video from another host, so none of these moves.
 */
const twimgMedia: Rule = {
  name: "pbs.twimg.com media",
  plan: (link) =>
    web.has(link.protocol) &&
    link.hostname === "pbs.twimg.com" &&
    link.pathname.startsWith("/media/")
      ? show(link, {
          _tag: "Image",
          animated: false,
          src: `https://pbs.twimg.com${link.pathname}${link.search}`,
        })
      : undefined,
};

const gifv = /^\/(?<id>[a-z0-9]+)\.gifv$/iu;

/**
 * An imgur `.gifv` is an HTML page around a video. The `.mp4` of the same id is the video.
 */
const imgurGifv: Rule = {
  name: "imgur gifv",
  plan: (link) => {
    const id = gifv.exec(link.pathname)?.groups?.id;

    return web.has(link.protocol) &&
      (link.hostname === "i.imgur.com" || link.hostname === "imgur.com") &&
      id !== undefined
      ? show(link, { _tag: "Video", src: `https://i.imgur.com/${id}.mp4` })
      : undefined;
  },
};

/** The rules, in the order they are tried. A site's own rule comes before any host's. */
const rules: readonly Rule[] = [twimgMedia, imgurGifv, mediaExtension];

/**
 * What to do for a link: the plan of the first rule that matches it, or else asking the
 * Daemon to read it as it is, as for any link that is not an address.
 * @param link - The link, as written in a Message.
 * @returns Its plan.
 */
export const planOf = (link: string): Plan => {
  const asked: Plan = { _tag: "Ask", link };
  const parsed = Url.fromString(link);

  if (Result.isFailure(parsed)) {
    return asked;
  }

  for (const rule of rules) {
    const plan = rule.plan(parsed.success);

    if (plan !== undefined) {
      return plan;
    }
  }

  return asked;
};
