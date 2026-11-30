/**
 * The link rules: what a link is, decided from its address alone, as a plan. A rule either
 * shows a Preview at once, reads one JSON answer from the browser and maps it to a Preview,
 * or leaves the link to the Daemon to read. The first rule that matches decides, and a link
 * no rule matches is asked of the Daemon as it is.
 *
 * Each site's accommodation is one rule, with the reason for it beside it.
 *
 * @packageDocumentation
 */
import { Predicate, Result, Schema, SchemaGetter } from "effect";
import type { Types } from "effect";
import { Url } from "effect/http";

import type { Media, Player, Preview, Words } from "./preview.ts";

/**
 * What to do for a link: `Show` a Preview now, with no request; `Read` an address as JSON
 * from the browser, and decode the answer to a Preview with `answer`; or `Ask` the Daemon to
 * read a link, which may be another than the one given.
 */
export type Plan =
  | { readonly _tag: "Show"; readonly preview: Preview }
  | {
      readonly _tag: "Read";
      readonly address: string;
      readonly answer: Schema.Decoder<Preview>;
    }
  | { readonly _tag: "Ask"; readonly link: string };

/**
 * A rule: a name, the plan for a link it matches, or nothing for one it does not, and the
 * hosts its plans read from and frame, for the page's content security policy.
 */
interface Rule {
  readonly name: string;
  readonly plan: (link: URL) => Plan | undefined;
  readonly reads?: readonly string[];
  readonly frames?: readonly string[];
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

/**
 * A Preview a rule built from a site's answer. The answer's own Schema is what makes it one,
 * so this only stands for it as the end of the decoding.
 */
const Built = Schema.declare((input: unknown): input is Preview => Predicate.isObject(input));

/**
 * A Schema that decodes a site's answer to a Preview, one way only: nothing is ever encoded
 * back to the site.
 * @param answer - The answer's Schema.
 * @param preview - The Preview it maps to.
 * @returns The Schema.
 */
const decodedAs = <A>(answer: Schema.Decoder<A>, preview: (decoded: A) => Preview) =>
  answer.pipe(
    Schema.decodeTo(Built, {
      decode: SchemaGetter.transform(preview),
      encode: SchemaGetter.forbiddenEncoding,
    })
  );

/** The host YouTube answers oEmbed from, which answers a page on another origin. */
const youtubeOEmbed = "www.youtube.com";

/** The host YouTube's player is framed from, which sets no cookie until it plays. */
const youtubeFrame = "www.youtube-nocookie.com";

const youtubeHosts: ReadonlySet<string> = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
]);

const youtubeId = /^[\w-]{11}$/u;

/** A video's own path on YouTube: a Short, or a stream, by its id. */
const youtubePath = /^\/(?:shorts|live)\/(?<id>[^/]+)\/?$/u;

/** A start time as YouTube writes one: seconds alone, or in hours, minutes and seconds. */
const youtubeStart = /^(?:(?<hours>\d+)h)?(?:(?<minutes>\d+)m)?(?:(?<seconds>\d+)s?)?$/u;

/**
 * The video a YouTube link is of: a `watch` page, a Short, a stream, or a `youtu.be` link,
 * on YouTube or YouTube Music.
 * @param link - The link.
 * @returns Its id, or nothing when it is not a video's.
 */
const youtubeIdOf = (link: URL): string | undefined => {
  if (!web.has(link.protocol)) {
    return undefined;
  }

  let id: string | undefined = undefined;

  if (link.hostname === "youtu.be") {
    id = link.pathname.slice(1);
  } else if (youtubeHosts.has(link.hostname)) {
    id =
      link.pathname === "/watch"
        ? (link.searchParams.get("v") ?? undefined)
        : youtubePath.exec(link.pathname)?.groups?.id;
  }

  return id !== undefined && youtubeId.test(id) ? id : undefined;
};

/**
 * Where a YouTube link starts, from its `t` or `start`, or else a `t` in its fragment, as
 * older links write it and YouTube still honours, in whole seconds.
 * @param link - The link.
 * @returns The second, or nothing to start at the beginning.
 */
const youtubeStartOf = (link: URL): number | undefined => {
  const groups = youtubeStart.exec(
    link.searchParams.get("t") ??
      link.searchParams.get("start") ??
      new URLSearchParams(link.hash.slice(1)).get("t") ??
      ""
  )?.groups;

  const seconds =
    Number(groups?.hours ?? 0) * 3600 +
    Number(groups?.minutes ?? 0) * 60 +
    Number(groups?.seconds ?? 0);

  return seconds > 0 ? seconds : undefined;
};

/** What YouTube's oEmbed answers that a Preview shows. */
const YouTubeOEmbed = Schema.Struct({
  author_name: Schema.optionalKey(Schema.String),
  thumbnail_url: Schema.optionalKey(Schema.String),
  title: Schema.String,
});

/**
 * The Preview of a YouTube video, from what oEmbed answered.
 * @param link - The link.
 * @param frame - The player's frame.
 * @param answer - What oEmbed answered.
 * @returns The Preview: its title and channel, under its player.
 */
const youtubePreview = (link: URL, frame: string, answer: typeof YouTubeOEmbed.Type): Preview => {
  const player: Types.Mutable<Player> = { _tag: "Player", frame };
  const words: Types.Mutable<Words> = { site: "YouTube", title: answer.title };

  if (answer.thumbnail_url !== undefined) {
    player.poster = answer.thumbnail_url;
  }

  if (answer.author_name !== undefined) {
    words.description = answer.author_name;
  }

  return { link: link.href, media: player, words };
};

/**
 * The plan for a YouTube video: one oEmbed read, and its player framed from YouTube's
 * cookieless host, starting where the link says. oEmbed is asked of the `watch` address,
 * whichever form the link took, since that is the one form it answers for every video. The
 * frame plays on its first load, since it loads only once play is pressed, and plays in
 * place, where iOS would otherwise take it fullscreen.
 * @param link - The link.
 * @param id - The video's id.
 * @returns The plan.
 */
const youtubePlan = (link: URL, id: string): Plan => {
  const start = youtubeStartOf(link);
  const frame = `https://${youtubeFrame}/embed/${id}?autoplay=1&playsinline=1${start === undefined ? "" : `&start=${start}`}`;
  const watch = `https://www.youtube.com/watch?v=${id}`;

  return {
    _tag: "Read",
    address: `https://${youtubeOEmbed}/oembed?format=json&url=${encodeURIComponent(watch)}`,
    answer: decodedAs(YouTubeOEmbed, (answer) => youtubePreview(link, frame, answer)),
  };
};

/** YouTube, in every form a video's link takes: watch, `youtu.be`, Shorts, live and Music. */
const youtube: Rule = {
  frames: [youtubeFrame],
  name: "YouTube",
  plan: (link) => {
    const id = youtubeIdOf(link);

    return id === undefined ? undefined : youtubePlan(link, id);
  },
  reads: [youtubeOEmbed],
};

/**
 * The host FxEmbed answers a post's JSON from, which answers a page on another origin.
 *
 * X answers nothing about a post to anyone not signed in, and its own API needs a paid key,
 * so a post is read from FxEmbed, a third party that reads X for embeds. This rule is the
 * only one that depends on it: to swap it or drop it, change this rule alone.
 */
const fxembed = "api.fxtwitter.com";

/** X under both its names, and the FxEmbed and vxTwitter hosts a User pastes in their place. */
const xHosts: ReadonlySet<string> = new Set([
  "x.com",
  "twitter.com",
  "fixupx.com",
  "fxtwitter.com",
  "vxtwitter.com",
  "fixvx.com",
]);

/**
 * A post's own address: `/<user>/status/<id>`, or with no user as `/i/status/<id>` or
 * FxEmbed's `/status/<id>`, perhaps opened at one of its photos or videos, and perhaps with
 * the language FxEmbed translates it into, which the Preview leaves untranslated.
 */
const xPost =
  /^\/(?:(?:i\/web|i|\w{1,15})\/)?status\/(?<id>\d{1,20})(?:\/(?:photo|video)\/\d)?(?:\/[a-z]{2})?\/?$/u;

/** One piece of a post's media, as FxEmbed answers it. */
const FxEmbedMedia = Schema.Struct({
  thumbnail_url: Schema.optionalKey(Schema.String),
  type: Schema.String,
  url: Schema.String,
});

/** What FxEmbed answers of a post that a Preview shows. */
const FxEmbedPost = Schema.Struct({
  tweet: Schema.Struct({
    author: Schema.Struct({ name: Schema.String, screen_name: Schema.String }),
    media: Schema.optionalKey(
      Schema.NullOr(Schema.Struct({ all: Schema.optionalKey(Schema.Array(FxEmbedMedia)) }))
    ),
    text: Schema.String,
  }),
});

/**
 * A post's first photo or video. FxEmbed names a GIF on X as one too, since X serves it as a
 * video that loops.
 * @param media - The post's media, in order.
 * @returns The first that is shown, or nothing.
 */
const xMediaOf = (media: readonly (typeof FxEmbedMedia.Type)[]): Media | undefined => {
  for (const piece of media) {
    if (piece.type === "photo") {
      return { _tag: "Image", animated: false, src: piece.url };
    }

    if (piece.type === "video" || piece.type === "gif") {
      return piece.thumbnail_url === undefined
        ? { _tag: "Video", src: piece.url }
        : { _tag: "Video", poster: piece.thumbnail_url, src: piece.url };
    }
  }

  return undefined;
};

/**
 * The Preview of a post, from what FxEmbed answered: its author over its text, and its first
 * photo or video.
 * @param link - The link.
 * @param answer - What FxEmbed answered.
 * @returns The Preview.
 */
const xPreview = (link: URL, answer: typeof FxEmbedPost.Type): Preview => {
  const { author, media, text } = answer.tweet;

  const words: Types.Mutable<Words> = {
    site: "X",
    title: `${author.name} (@${author.screen_name})`,
  };

  if (text !== "") {
    words.description = text;
  }

  const shown = xMediaOf(media?.all ?? []);

  return shown === undefined
    ? { link: link.href, words }
    : { link: link.href, media: shown, words };
};

/**
 * An X post, on X under either name or through a fixer host: one read of FxEmbed's JSON for
 * its author, its text, and its first photo or video.
 */
const x: Rule = {
  name: "X",
  plan: (link) => {
    const id = xPost.exec(link.pathname)?.groups?.id;

    return web.has(link.protocol) &&
      xHosts.has(link.hostname.replace(/^(?:www|mobile)\./u, "")) &&
      id !== undefined
      ? {
          _tag: "Read",
          address: `https://${fxembed}/status/${id}`,
          answer: decodedAs(FxEmbedPost, (answer) => xPreview(link, answer)),
        }
      : undefined;
  },
  reads: [fxembed],
};

/** A post's own address on a Tumblr blog: `<blog>.tumblr.com/post/<id>`, perhaps with a slug. */
const tumblrPost = /^\/post\/(?<id>\d+)(?:\/[^/]*)?\/?$/u;

/** A blog's name, as one label of a host under `tumblr.com`. */
const tumblrBlog = /^(?<blog>[a-z0-9-]+)\.tumblr\.com$/u;

/**
 * Tumblr: a blog's own post address answers every agent tried a JavaScript challenge, a 403,
 * where Tumblr's main host answers the same post's tags at `www.tumblr.com/<blog>/<id>`. So
 * the Daemon is asked to read it there.
 */
const tumblr: Rule = {
  name: "Tumblr",
  plan: (link) => {
    const blog = tumblrBlog.exec(link.hostname)?.groups?.blog;
    const id = tumblrPost.exec(link.pathname)?.groups?.id;

    return web.has(link.protocol) && blog !== undefined && blog !== "www" && id !== undefined
      ? { _tag: "Ask", link: `https://www.tumblr.com/${blog}/${id}` }
      : undefined;
  },
};

/** The rules, in the order they are tried. A site's own rule comes before any host's. */
const rules: readonly Rule[] = [twimgMedia, imgurGifv, youtube, x, tumblr, mediaExtension];

/** The hosts the rules read JSON from, which the page must be allowed to connect to. */
export const hostsRead: readonly string[] = [...new Set(rules.flatMap((rule) => rule.reads ?? []))];

/** The hosts the rules frame a player from, which the page must be allowed to frame. */
export const hostsFramed: readonly string[] = [
  ...new Set(rules.flatMap((rule) => rule.frames ?? [])),
];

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
