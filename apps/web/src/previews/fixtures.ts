/**
 * One Preview of every shape, for the view's tests and the development page, so each can be
 * looked at without a live site: words alone, each kind of media alone, words with each
 * kind, a plain text's first lines, a long title, no description, and a tall image and a
 * wide one. Images are drawn here, and a video or a sound names a host that never answers,
 * so its box is drawn empty.
 *
 * @packageDocumentation
 */
import type { Preview } from "@iirc/link-rules";

/**
 * An image of a size, drawn as an SVG, as a `data:` link.
 * @param width - Its width.
 * @param height - Its height.
 * @param fill - Its colour.
 * @returns The link.
 */
const drawing = (width: number, height: number, fill: string): string =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="${fill}"/><circle cx="${width / 2}" cy="${height / 2}" r="${Math.min(width, height) / 4}" fill="white"/></svg>`
  )}`;

const square = drawing(400, 400, "#6a8caf");
const tall = drawing(300, 900, "#af6a8c");
const wide = drawing(1600, 300, "#8caf6a");
const poster = drawing(1280, 720, "#555577");

/** Every shape, each with what it shows. */
export const fixtures: readonly { readonly name: string; readonly preview: Preview }[] = [
  {
    name: "words alone",
    preview: {
      link: "https://example.org/article",
      words: {
        description: "A page's description, which runs on for a while to show how it is cut.",
        site: "Example",
        title: "A page's title",
      },
    },
  },
  {
    name: "an image alone",
    preview: {
      link: "https://example.org/cat.png",
      media: { _tag: "Image", animated: false, src: square },
    },
  },
  {
    name: "an animated image alone",
    preview: {
      link: "https://example.org/dance.gif",
      media: { _tag: "Image", animated: true, src: square },
    },
  },
  {
    name: "a video alone",
    preview: {
      link: "https://media.invalid/clip.mp4",
      media: { _tag: "Video", src: "https://media.invalid/clip.mp4" },
    },
  },
  {
    name: "a sound alone",
    preview: {
      link: "https://media.invalid/song.mp3",
      media: { _tag: "Sound", src: "https://media.invalid/song.mp3" },
    },
  },
  {
    name: "a player alone",
    preview: {
      link: "https://player.invalid/watch",
      media: { _tag: "Player", frame: "https://player.invalid/embed", poster },
    },
  },
  {
    name: "words with an image",
    preview: {
      link: "https://example.org/gallery",
      media: { _tag: "Image", animated: false, src: square },
      words: { description: "A page with an image.", site: "Example", title: "A gallery" },
    },
  },
  {
    name: "words with a video",
    preview: {
      link: "https://example.org/post",
      media: { _tag: "Video", poster, src: "https://media.invalid/post.mp4" },
      words: { description: "The post's text.", site: "Example", title: "Someone (@someone)" },
    },
  },
  {
    name: "words with a sound",
    preview: {
      link: "https://example.org/track",
      media: { _tag: "Sound", src: "https://media.invalid/track.mp3" },
      words: { site: "Example", title: "A track" },
    },
  },
  {
    name: "words with a player",
    preview: {
      link: "https://example.org/watch?v=1",
      media: { _tag: "Player", frame: "https://player.invalid/embed/1", poster },
      words: { site: "Example", title: "A video's title" },
    },
  },
  {
    name: "a plain text",
    preview: {
      link: "https://paste.example.org/raw/build.log",
      words: {
        description:
          "$ bun run build\nbundling 412 modules\nwrote dist/index.js (88 KB)\ndone in 1.2s",
        site: "paste.example.org",
        title: "build.log",
      },
    },
  },
  {
    name: "a long title",
    preview: {
      link: "https://example.org/long",
      words: {
        description: "A short description.",
        title:
          "A title so long that it cannot fit on the lines a title is given, and so is cut where they end, however wide the Pane",
      },
    },
  },
  {
    name: "no description",
    preview: {
      link: "https://example.org/bare",
      words: { site: "Example", title: "A page with no description" },
    },
  },
  {
    name: "a tall image",
    preview: {
      link: "https://example.org/tall.png",
      media: { _tag: "Image", animated: false, src: tall },
    },
  },
  {
    name: "a wide image",
    preview: {
      link: "https://example.org/wide.png",
      media: { _tag: "Image", animated: false, src: wide },
    },
  },
];
