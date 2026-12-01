// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";

import { composerState } from "../composer/composer-state.ts";
import { drawn, restored } from "../previews/testing/drawn.tsx";
import { fixtures, place } from "./fixtures.ts";
import { PendingUploads } from "./pending-uploads.tsx";
import { uploadingState } from "./state.ts";

// React warns about updates outside `act` unless told this is a test.
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/**
 * Draws the fixture of a name as a composer does.
 * @param name - Its name.
 * @returns What the Owner sees: all its words, and of its one file, its words beside its
 *   thumbnail and the names of its buttons.
 */
const seen = async (name: string) => {
  const found = fixtures.find((one) => one.name === name);

  if (found === undefined) {
    throw new Error(`no fixture of ${name}`);
  }

  const container = await drawn(<PendingUploads place={place} />, [
    [uploadingState, found.state],
    [composerState, found.composers],
  ]);

  return {
    buttons: [...container.querySelectorAll("li button")].map(
      (button) => button.getAttribute("aria-label") ?? button.textContent
    ),
    text: container.textContent,
    words: container.querySelector("li")?.children[1]?.textContent,
  };
};

describe(PendingUploads, () => {
  afterEach(restored);

  // Every state the development page shows says something, rather than drawing nothing.
  it.each(fixtures.map(({ name }) => [name]))("draws %s", async (name) => {
    const { text } = await seen(name);

    expect(text).not.toBe("");
  });

  // The Owner sees how far along a file is, not just a bar.
  it("shows how much was sent as a whole percentage once the browser said", async () => {
    const before = await seen("sending, before the browser said how much");
    const after = await seen("sending at a percentage");

    expect([before.words, after.words]).toStrictEqual([
      "holiday.jpg · 2.4 MB",
      "holiday.jpg · 2.4 MB42%",
    ]);
  });

  // Retry is offered where the same bytes could fare otherwise, and never for a refusal.
  it("offers a retry for a file stalled, and none for one the daemon refused", async () => {
    const stalled = await seen("stalled");
    const refused = await seen("refused");

    expect([stalled.buttons, refused.buttons]).toStrictEqual([
      ["retry holiday.jpg", "dismiss holiday.jpg"],
      ["dismiss holiday.jpg"],
    ]);
  });

  it("offers to remove a kept file from this message, which leaves its link to the Upload", async () => {
    const { buttons, words } = await seen("kept");

    expect({ buttons, words }).toStrictEqual({
      buttons: ["rename holiday.jpg", "remove holiday.jpg from this message"],
      words: "holiday.jpg · 2.4 MBhttps://files.example.org/0123456789abcdef/holiday.jpg",
    });
  });
});
