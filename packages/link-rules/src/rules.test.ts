import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import type { Media } from "./preview.ts";
import fxembedImage from "./recorded/fxembed-image.json" with { type: "json" };
import fxembedText from "./recorded/fxembed-text.json" with { type: "json" };
import fxembedVideo from "./recorded/fxembed-video.json" with { type: "json" };
import { hostsFramed, hostsRead, planOf } from "./rules.ts";

const shown = (link: string, media: Media) => ({ _tag: "Show", preview: { link, media } });

const asked = (link: string) => ({ _tag: "Ask", link });

describe(planOf, () => {
  it.each([
    // A path ending in a known media extension, on any host.
    [
      "https://example.org/a/cat.png",
      shown("https://example.org/a/cat.png", {
        _tag: "Image",
        animated: false,
        src: "https://example.org/a/cat.png",
      }),
    ],
    [
      "https://example.org/CAT.JPG?size=large#top",
      shown("https://example.org/CAT.JPG?size=large#top", {
        _tag: "Image",
        animated: false,
        src: "https://example.org/CAT.JPG?size=large#top",
      }),
    ],
    [
      "https://example.org/dance.gif",
      shown("https://example.org/dance.gif", {
        _tag: "Image",
        animated: true,
        src: "https://example.org/dance.gif",
      }),
    ],
    [
      "https://example.org/spin.apng",
      shown("https://example.org/spin.apng", {
        _tag: "Image",
        animated: true,
        src: "https://example.org/spin.apng",
      }),
    ],
    [
      "https://example.org/clip.webm",
      shown("https://example.org/clip.webm", {
        _tag: "Video",
        src: "https://example.org/clip.webm",
      }),
    ],
    [
      "https://example.org/clip.MP4",
      shown("https://example.org/clip.MP4", { _tag: "Video", src: "https://example.org/clip.MP4" }),
    ],
    [
      "https://example.org/song.mp3",
      shown("https://example.org/song.mp3", { _tag: "Sound", src: "https://example.org/song.mp3" }),
    ],
    [
      "https://example.org/song.flac",
      shown("https://example.org/song.flac", {
        _tag: "Sound",
        src: "https://example.org/song.flac",
      }),
    ],
    // X's image host, by its path alone.
    [
      "https://pbs.twimg.com/media/GabcXYZ?format=jpg&name=small",
      shown("https://pbs.twimg.com/media/GabcXYZ?format=jpg&name=small", {
        _tag: "Image",
        animated: false,
        src: "https://pbs.twimg.com/media/GabcXYZ?format=jpg&name=small",
      }),
    ],
    [
      "https://pbs.twimg.com/media/GabcXYZ.jpg",
      shown("https://pbs.twimg.com/media/GabcXYZ.jpg", {
        _tag: "Image",
        animated: false,
        src: "https://pbs.twimg.com/media/GabcXYZ.jpg",
      }),
    ],
    [
      "http://pbs.twimg.com/media/GabcXYZ?format=png",
      shown("http://pbs.twimg.com/media/GabcXYZ?format=png", {
        _tag: "Image",
        animated: false,
        src: "https://pbs.twimg.com/media/GabcXYZ?format=png",
      }),
    ],
    // An imgur `.gifv` as the `.mp4` of the same id.
    [
      "https://i.imgur.com/AbC123.gifv",
      shown("https://i.imgur.com/AbC123.gifv", {
        _tag: "Video",
        src: "https://i.imgur.com/AbC123.mp4",
      }),
    ],
    [
      "http://imgur.com/AbC123.gifv",
      shown("http://imgur.com/AbC123.gifv", {
        _tag: "Video",
        src: "https://i.imgur.com/AbC123.mp4",
      }),
    ],
  ])("shows %s at once", (link, plan) => {
    expect(planOf(link)).toStrictEqual(plan);
  });

  it.each([
    // A page.
    "https://example.org/",
    "https://example.org/article",
    // An extension no browser shows, or none at all.
    "https://example.org/report.pdf",
    "https://example.org/photo.tiff",
    "https://example.org/png",
    "https://example.org/archive.png.zip",
    // A YouTube address that is no video's, and look-alikes of YouTube's hosts.
    "https://www.youtube.com/",
    "https://www.youtube.com/@jawed",
    "https://www.youtube.com/watch",
    "https://www.youtube.com/watch?v=short",
    "https://www.youtube.com/playlist?list=PL0123456789",
    "https://www.youtube.com/shorts/",
    "https://youtu.be/",
    "https://youtu.be/jNQXAC9IVRw/extra",
    "https://www.youtube.com.example.org/watch?v=jNQXAC9IVRw",
    "https://notyoutube.com/watch?v=jNQXAC9IVRw",
    "https://youtu.be.example.org/jNQXAC9IVRw",
    "ftp://youtu.be/jNQXAC9IVRw",
    // An extension in the query or the fragment, not the path.
    "https://example.org/view?file=cat.png",
    "https://example.org/page#cat.png",
    // Media over `http`, which the page does not load.
    "http://example.org/cat.png",
    // A look-alike of X's image host, and a path on it that is not media.
    "https://pbs.twimg.com.example.org/media/GabcXYZ",
    "https://notpbs.twimg.com/media/GabcXYZ",
    "https://pbs.twimg.com/profile_images/1/me",
    // A look-alike of imgur, and an imgur page that is not a `.gifv`.
    "https://i.imgur.com.example.org/AbC123.gifv",
    "https://i.imgur.com/a/AbC123",
    "https://i.imgur.com/a/AbC123.gifv",
    // X's image host or imgur under a scheme that is not the web's.
    "irc://imgur.com/AbC123.gifv",
    "ftp://pbs.twimg.com/media/GabcXYZ",
    // Not an address.
    "not a link",
  ])("asks the Daemon for %s", (link) => {
    expect(planOf(link)).toStrictEqual(asked(link));
  });

  it.each([
    [
      "https://mono-red-menace.tumblr.com/post/804859924490452992",
      "https://www.tumblr.com/mono-red-menace/804859924490452992",
    ],
    [
      "http://ccgscans.tumblr.com/post/123/a-slug?source=share#notes",
      "https://www.tumblr.com/ccgscans/123",
    ],
  ])("asks the Daemon for the Tumblr post %s at Tumblr's main host", (link, at) => {
    expect(planOf(link)).toStrictEqual(asked(at));
  });

  it.each([
    "https://www.tumblr.com/post/1",
    "https://www.tumblr.com/mono-red-menace/804859924490452992",
    "https://staff.tumblr.com/",
    "https://staff.tumblr.com/tagged/post",
    "https://staff.tumblr.com/post/notanumber",
    "https://a.b.tumblr.com/post/1",
    "https://staff.tumblr.com.example.org/post/1",
    "https://staff.nottumblr.com/post/1",
    "ftp://staff.tumblr.com/post/1",
  ])("asks the Daemon for %s as it is, as no Tumblr post", (link) => {
    expect(planOf(link)).toStrictEqual(asked(link));
  });
});

/**
 * What YouTube's oEmbed answered for `https://www.youtube.com/watch?v=jNQXAC9IVRw`, as it
 * came, with the fields no Preview shows.
 */
const recorded = {
  author_name: "jawed",
  author_url: "https://www.youtube.com/@jawed",
  height: 150,
  html: '<iframe width="200" height="150" src="https://www.youtube.com/embed/jNQXAC9IVRw?feature=oembed" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen title="Me at the zoo"></iframe>',
  provider_name: "YouTube",
  provider_url: "https://www.youtube.com/",
  thumbnail_height: 360,
  thumbnail_url: "https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg",
  thumbnail_width: 480,
  title: "Me at the zoo",
  type: "video",
  version: "1.0",
  width: 200,
};

const oembed = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(
  "https://www.youtube.com/watch?v=jNQXAC9IVRw"
)}`;

/** FxEmbed's answer for a post it could not find. */
const notFound = { code: 404, message: "NOT_FOUND", tweet: null };

/** A site's answer to a read: one recorded, or a part of one. */
type Answered =
  | Partial<typeof recorded>
  | (typeof fxembed)[keyof typeof fxembed]
  | typeof notFound
  | typeof mixedMedia;

/**
 * A plan that reads, as what it reads and the Preview it makes of an answer.
 * @param link - The link.
 * @param answer - The site's answer.
 * @returns What it reads and makes, or the plan itself when it does not read.
 */
const read = (link: string, answer: Answered) => {
  const plan = planOf(link);

  return plan._tag === "Read"
    ? { address: plan.address, preview: Schema.decodeSync(plan.answer)(answer) }
    : plan;
};

/**
 * The Preview the recorded answer makes for a link, framed as given.
 * @param link - The link.
 * @param frame - The player's frame.
 * @returns What its plan reads, and the Preview.
 */
const zoo = (link: string, frame: string) => ({
  address: oembed,
  preview: {
    link,
    media: {
      _tag: "Player",
      frame,
      poster: "https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg",
    },
    words: { description: "jawed", site: "YouTube", title: "Me at the zoo" },
  },
});

// `playsinline` keeps iOS from taking the video out of the Timeline to play it fullscreen.
const embed = "https://www.youtube-nocookie.com/embed/jNQXAC9IVRw?autoplay=1&playsinline=1";

describe("YouTube", () => {
  it.each([
    ["https://www.youtube.com/watch?v=jNQXAC9IVRw", embed],
    ["https://youtube.com/watch?feature=share&v=jNQXAC9IVRw", embed],
    ["https://m.youtube.com/watch?v=jNQXAC9IVRw", embed],
    ["http://www.youtube.com/watch?v=jNQXAC9IVRw", embed],
    ["https://youtu.be/jNQXAC9IVRw", embed],
    ["https://youtu.be/jNQXAC9IVRw?si=AbCdEf", embed],
    ["https://www.youtube.com/shorts/jNQXAC9IVRw", embed],
    ["https://www.youtube.com/live/jNQXAC9IVRw?feature=shared", embed],
    ["https://music.youtube.com/watch?v=jNQXAC9IVRw&list=RDAMVM", embed],
    // A start time, in each way a link writes one, is where the player starts.
    ["https://youtu.be/jNQXAC9IVRw?t=42", `${embed}&start=42`],
    ["https://www.youtube.com/watch?v=jNQXAC9IVRw&t=42s", `${embed}&start=42`],
    ["https://www.youtube.com/watch?v=jNQXAC9IVRw&t=1h2m3s", `${embed}&start=3723`],
    ["https://www.youtube.com/watch?v=jNQXAC9IVRw&t=1m", `${embed}&start=60`],
    ["https://www.youtube.com/watch?v=jNQXAC9IVRw&start=90", `${embed}&start=90`],
    ["https://www.youtube.com/watch?v=jNQXAC9IVRw#t=30", `${embed}&start=30`],
    ["https://www.youtube.com/watch?v=jNQXAC9IVRw&t=1m#t=30", `${embed}&start=60`],
    // A start time that is none starts at the beginning.
    ["https://youtu.be/jNQXAC9IVRw?t=0", embed],
    ["https://youtu.be/jNQXAC9IVRw?t=soon", embed],
  ])("reads %s with one oEmbed read, framed as %s", (link, frame) => {
    expect(read(link, recorded)).toStrictEqual(zoo(link, frame));
  });

  it("shows a video oEmbed answers with a title alone, with no poster or channel", () => {
    expect(read("https://youtu.be/jNQXAC9IVRw", { title: "Me at the zoo" })).toStrictEqual({
      address: oembed,
      preview: {
        link: "https://youtu.be/jNQXAC9IVRw",
        media: { _tag: "Player", frame: embed },
        words: { site: "YouTube", title: "Me at the zoo" },
      },
    });
  });

  it("refuses an answer with no title", () => {
    expect(() => read("https://youtu.be/jNQXAC9IVRw", { author_name: "jawed" })).toThrow(/title/u);
  });

  // The page refuses a connection or a frame to any other host, so a rule that strayed
  // would show nothing.
  it("reads from and frames only hosts the rules give for the page's policy", () => {
    const made = read("https://youtu.be/jNQXAC9IVRw?t=1", recorded);

    expect(
      "address" in made && made.preview.media?._tag === "Player"
        ? {
            framed: hostsFramed.includes(new URL(made.preview.media.frame).hostname),
            read: hostsRead.includes(new URL(made.address).hostname),
          }
        : made
    ).toStrictEqual({ framed: true, read: true });
  });
});

/** What FxEmbed answered for three posts, as it came: text alone, with a photo, and with a video. */
const fxembed = {
  image: fxembedImage,
  text: fxembedText,
  video: fxembedVideo,
};

/** A post whose media starts with one no Preview shows, then a GIF, then a photo. */
const mixedMedia = {
  tweet: {
    ...fxembedText.tweet,
    media: {
      all: [
        { type: "poll", url: "https://example.org/poll" },
        { type: "gif", url: "https://video.twimg.com/tweet_video/a.mp4" },
        { type: "photo", url: "https://pbs.twimg.com/media/b.jpg" },
      ],
    },
  },
};

const jack = {
  link: "https://x.com/jack/status/20",
  words: { description: "just setting up my twttr", site: "X", title: "jack (@jack)" },
};

describe("X", () => {
  it.each([
    "https://x.com/jack/status/20",
    "https://twitter.com/jack/status/20",
    "https://fixupx.com/jack/status/20",
    "https://fxtwitter.com/jack/status/20",
    "https://vxtwitter.com/jack/status/20",
    "https://fixvx.com/jack/status/20",
    "https://www.x.com/jack/status/20",
    "https://mobile.twitter.com/jack/status/20",
    "http://twitter.com/jack/status/20?s=20&t=abc",
    "https://x.com/i/status/20",
    "https://x.com/i/web/status/20",
    "https://x.com/jack/status/20/",
    "https://x.com/jack/status/20/photo/1",
    "https://x.com/jack/status/20/video/1",
    // FxEmbed's own routes: a post with no user, and one translated into a language.
    "https://fixupx.com/status/20",
    "https://fxtwitter.com/jack/status/20/ja",
    "https://fxtwitter.com/jack/status/20/photo/1/en",
  ])("reads the post %s from FxEmbed", (link) => {
    expect(read(link, fxembed.text)).toStrictEqual({
      address: "https://api.fxtwitter.com/status/20",
      preview: { ...jack, link },
    });
  });

  it.each([
    // A profile, and an address of X's that is no post's.
    "https://x.com/jack",
    "https://twitter.com/jack/",
    "https://x.com/jack/likes",
    "https://x.com/home",
    "https://x.com/search?q=status",
    "https://x.com/jack/status/",
    "https://x.com/jack/status/notanumber",
    "https://x.com/jack/status/20/likes",
    "https://x.com/i/lists/20",
    // Look-alikes of X's hosts, and a scheme that is not the web's.
    "https://x.com.example.org/jack/status/20",
    "https://notx.com/jack/status/20",
    "https://fixupx.com.example.org/jack/status/20",
    "ftp://x.com/jack/status/20",
  ])("asks the Daemon for %s as it is, as no post", (link) => {
    expect(planOf(link)).toStrictEqual(asked(link));
  });

  it("shows a post's first photo or video, past media it does not show", () => {
    expect(read(jack.link, mixedMedia)).toStrictEqual({
      address: "https://api.fxtwitter.com/status/20",
      preview: {
        ...jack,
        media: { _tag: "Video", src: "https://video.twimg.com/tweet_video/a.mp4" },
      },
    });
  });

  it("shows a post's photo under its author and text", () => {
    const link = "https://twitter.com/TheEllenShow/status/440322224407314432";

    expect(read(link, fxembed.image)).toStrictEqual({
      address: "https://api.fxtwitter.com/status/440322224407314432",
      preview: {
        link,
        media: {
          _tag: "Image",
          animated: false,
          src: "https://pbs.twimg.com/media/BhxWutnCEAAtEQ6.jpg?name=orig",
        },
        words: {
          description: "If only Bradley's arm was longer. Best photo ever. #oscars",
          site: "X",
          title: "The Ellen Show (@TheEllenShow)",
        },
      },
    });
  });

  it("shows a post's video, with its still, under its author and text", () => {
    const link = "https://fixupx.com/SpaceX/status/1732824684683784516";

    expect(read(link, fxembed.video)).toStrictEqual({
      address: "https://api.fxtwitter.com/status/1732824684683784516",
      preview: {
        link,
        media: {
          _tag: "Video",
          poster:
            "https://pbs.twimg.com/ext_tw_video_thumb/1732820284301058052/pu/img/A-6jgWgxmMJ43_YO.jpg",
          src: "https://video.twimg.com/ext_tw_video/1732820284301058052/pu/vid/avc1/1920x1080/K2NITCly19drRgED.mp4?tag=14",
        },
        words: {
          description:
            "At dawn from the gateway to Mars, the launch of Starship’s second flight test",
          site: "X",
          title: "SpaceX (@SpaceX)",
        },
      },
    });
  });

  it("refuses FxEmbed's answer for a post it could not find", () => {
    expect(() => read(jack.link, notFound)).toThrow(/tweet/u);
  });

  it("reads only from a host the rules give for the page's policy", () => {
    const plan = planOf(jack.link);

    expect(
      plan._tag === "Read" ? { read: hostsRead.includes(new URL(plan.address).hostname) } : plan
    ).toStrictEqual({ read: true });
  });
});
