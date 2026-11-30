import { describe, expect, it } from "vitest";

import { startsCollapsed } from "./atoms.ts";

describe(startsCollapsed, () => {
  it.each([
    [{ chosen: undefined, direct: false, start: "open" }, false],
    [{ chosen: undefined, direct: false, start: "closed" }, true],
    // A Direct Message with no choice of its own waits, so a stranger's media loads only once opened.
    [{ chosen: undefined, direct: true, start: "open" }, true],
    [{ chosen: "on", direct: true, start: "open" }, false],
    [{ chosen: "on", direct: true, start: "closed" }, true],
  ] as const)("starts %o collapsed: %s", (where, collapsed) => {
    expect(startsCollapsed(where)).toBe(collapsed);
  });
});
