// @vitest-environment happy-dom
import { TailLine } from "@iirc/api";
import { Schema } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TailLineView } from "./tail-view.tsx";

const line = Schema.decodeSync(TailLine)({
  annotations: { network: "libera", size: 1_312_004, stored: true },
  at: 1_700_000_000_000,
  level: "Info",
  message: "Stored upload",
  n: 1,
});

/**
 * The words a line of the logs view shows, as a reader sees them.
 * @param shown - The line.
 * @returns Its words, after its time.
 */
const words = (shown: TailLine): string => {
  const container = document.createElement("div");

  container.innerHTML = renderToStaticMarkup(<TailLineView line={shown} />);

  return container.querySelector("li > span")?.textContent ?? "";
};

describe(TailLineView, () => {
  it.each([
    [{ duration: 0.4, name: "upload" }, "upload <1msStored upload"],
    [{ duration: 12.6, name: "http.server POST" }, "http.server POST 13msStored upload"],
    [{ duration: 1234, name: "upload" }, "upload 1s 234msStored upload"],
  ])("shows the span %o and how long it had run, before the words", (span, shown) => {
    expect(words({ ...line, span })).toBe(`${shown}network=liberasize=1312004stored=true`);
  });

  it("shows no span for a line logged outside one", () => {
    expect(words(line)).toBe("Stored uploadnetwork=liberasize=1312004stored=true");
  });
});
