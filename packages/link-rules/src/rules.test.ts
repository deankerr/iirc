import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import type { Media } from "./preview.ts";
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

/**
 * A plan that reads, as what it reads and the Preview it makes of an answer.
 * @param link - The link.
 * @param answer - The site's answer.
 * @returns What it reads and makes, or the plan itself when it does not read.
 */
const read = (link: string, answer: Partial<typeof recorded>) => {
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
