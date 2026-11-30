// @vitest-environment happy-dom
import type { Preview } from "@iirc/link-rules";
import { afterEach, describe, expect, it } from "vitest";

import { fixtures } from "./fixtures.ts";
import { PreviewView, StartsCollapsed } from "./preview-view.tsx";
import {
  drawn,
  framesGoNowhere,
  happened,
  pressed,
  reducingMotion,
  restored,
} from "./testing/drawn.tsx";

// React warns about updates outside `act` unless told this is a test.
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/**
 * The fixture by its name.
 * @param name - Its name.
 * @returns Its Preview.
 */
const fixture = (name: string): Preview => {
  const found = fixtures.find((one) => one.name === name);

  if (found === undefined) {
    throw new Error(`no fixture of ${name}`);
  }

  return found.preview;
};

/**
 * What a drawn Preview shows: its words, which media it holds, and what loads it.
 * @param container - Where it is drawn.
 * @returns What it shows.
 */
const seen = (container: HTMLElement) => ({
  frames: container.querySelectorAll("iframe").length,
  media: container.querySelector<HTMLElement>("[data-media]")?.dataset.media,
  playing: [...container.querySelectorAll("img, video, audio, iframe")].map((element) =>
    element.tagName.toLowerCase()
  ),
  words: container.querySelector("[data-words]")?.textContent ?? undefined,
});

const button = (container: HTMLElement, name: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);

describe(PreviewView, () => {
  afterEach(restored);

  it.each(fixtures.map(({ name, preview }) => [name, preview] as const))(
    "draws %s: its words and its media",
    async (_name, preview) => {
      const container = await drawn(<PreviewView preview={preview} />);
      const shown = seen(container);

      expect({
        media: shown.media,
        title: preview.words === undefined || shown.words?.includes(preview.words.title),
      }).toStrictEqual({
        media: preview.media?._tag.toLowerCase(),
        title: true,
      });
    }
  );

  it("draws a page's words as text alone, whatever markup they hold", async () => {
    const markup = '<img src="https://evil.example/x" onerror="alert(1)"><b>bold</b> &amp;';

    const container = await drawn(
      <PreviewView
        preview={{
          link: "https://example.org/page",
          words: { description: markup, site: `<i>site</i>`, title: `<script>x()</script>` },
        }}
      />
    );

    const words = container.querySelector("[data-words] > div:not([data-media])");

    expect({
      elements: [...(words?.querySelectorAll("*") ?? [])].map((element) => element.tagName),
      text: [...(words?.children ?? [])].map((child) =>
        [...child.childNodes].map((node) => [node.nodeType, node.textContent])
      ),
    }).toStrictEqual({
      elements: ["SPAN", "SPAN", "SPAN"],
      text: [
        [[Node.TEXT_NODE, "<script>x()</script>"]],
        [[Node.TEXT_NODE, markup]],
        [[Node.TEXT_NODE, "<i>site</i>"]],
      ],
    });
  });

  it("loads an image lazily, video and sound for their metadata alone, and each with no referrer", async () => {
    const image = await drawn(<PreviewView preview={fixture("an image alone")} />);
    const video = await drawn(<PreviewView preview={fixture("a video alone")} />);
    const sound = await drawn(<PreviewView preview={fixture("a sound alone")} />);
    const img = image.querySelector("img");

    expect({
      image: [img?.getAttribute("loading"), img?.getAttribute("referrerpolicy")],
      sound: sound.querySelector("audio")?.getAttribute("preload"),
      video: video.querySelector("video")?.getAttribute("preload"),
    }).toStrictEqual({
      image: ["lazy", "no-referrer"],
      sound: "metadata",
      video: "metadata",
    });
  });

  it("keeps an image's box as it was drawn once the image loads", async () => {
    const container = await drawn(<PreviewView preview={fixture("a tall image")} />);
    const box = container.querySelector("[data-media]");
    const before = box?.outerHTML;

    await happened(container.querySelector("img"), "load");

    expect({
      same: container.querySelector("[data-media]") === box,
      unchanged: box?.outerHTML === before,
    }).toStrictEqual({ same: true, unchanged: true });
  });

  it("opens an image larger when it is pressed", async () => {
    const container = await drawn(<PreviewView preview={fixture("an image alone")} />);

    await pressed(button(container, "enlarge cat.png"));

    const dialog = document.body.querySelector('[role="dialog"]');
    const inline = container.querySelector("img")?.getAttribute("src");

    expect([dialog?.querySelector("img")?.getAttribute("src"), inline]).toStrictEqual([
      inline,
      expect.stringMatching(/^data:image\/svg/u),
    ]);
  });

  it.each([
    ["moves at once", false, ["img"]],
    ["waits for a press under reduced motion", true, []],
  ] as const)("an animated image %s", async (_case, reduce, loaded) => {
    reducingMotion(reduce);

    const container = await drawn(<PreviewView preview={fixture("an animated image alone")} />);

    expect(seen(container).playing).toStrictEqual(loaded);
  });

  it("plays an animated image under reduced motion once pressed", async () => {
    reducingMotion(true);

    const container = await drawn(<PreviewView preview={fixture("an animated image alone")} />);

    await pressed(button(container, "play dance.gif"));

    expect(seen(container).playing).toStrictEqual(["img"]);
  });

  it("frames a player only once its play button is pressed, sending the page's origin alone", async () => {
    framesGoNowhere();

    const container = await drawn(<PreviewView preview={fixture("a player alone")} />);
    const before = seen(container).frames;

    await pressed(button(container, "play watch"));

    expect([
      before,
      seen(container).frames,
      container.querySelector("iframe")?.getAttribute("referrerpolicy"),
    ]).toStrictEqual([0, 1, "strict-origin-when-cross-origin"]);
  });

  it("unmounts a collapsed Preview's media, keeps its words, and draws it again expanded", async () => {
    const container = await drawn(<PreviewView preview={fixture("words with a video")} />);
    const toggle = button(container, "preview of Someone (@someone)");

    await pressed(toggle);

    const collapsed = { ...seen(container), expanded: toggle?.getAttribute("aria-expanded") };

    await pressed(toggle);

    expect({ collapsed, expanded: seen(container).playing }).toStrictEqual({
      collapsed: {
        expanded: "false",
        frames: 0,
        media: undefined,
        playing: [],
        words: "Someone (@someone)The post's text.Example",
      },
      expanded: ["video"],
    });
  });

  it("starts collapsed where its Message says, with no media until expanded", async () => {
    const container = await drawn(
      <StartsCollapsed value>
        <PreviewView preview={fixture("an image alone")} />
      </StartsCollapsed>
    );

    const before = seen(container).playing;

    await pressed(button(container, "preview of cat.png"));

    expect([before, seen(container).playing]).toStrictEqual([[], ["img"]]);
  });

  it("forgets a collapse when the page is loaded again", async () => {
    const preview = fixture("an image alone");
    const first = await drawn(<PreviewView preview={preview} />);

    await pressed(button(first, "preview of cat.png"));

    const reloaded = await drawn(<PreviewView preview={preview} />);

    expect([seen(first).media, seen(reloaded).media]).toStrictEqual([undefined, "image"]);
  });
});
