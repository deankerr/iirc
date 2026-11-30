import { describe, expect, it } from "vitest";

import type { Media } from "./preview.ts";
import { planOf } from "./rules.ts";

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
});
