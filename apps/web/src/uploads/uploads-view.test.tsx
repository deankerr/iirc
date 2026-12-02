// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runtime } from "../app/runtime.ts";
import { optionsFilter } from "../options/atoms.ts";
import { pressed } from "../previews/testing/drawn.tsx";
import { listFixtures } from "./list-fixtures.ts";
import { galleryShown } from "./list.ts";
import { listsAsked, standIn } from "./stand-in.ts";
import { UploadsView } from "./uploads-view.tsx";

// React warns about updates outside `act` unless told this is a test.
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** What each test drew, to take down after it. */
const drawings: (() => void)[] = [];

/**
 * Draws the view in a registry, as opening it does.
 * @param registry - The registry.
 * @returns Where it is drawn.
 */
const drawn = async (registry: AtomRegistry.AtomRegistry) => {
  const container = document.createElement("div");
  const root = createRoot(container);

  document.body.append(container);

  await act(async () => {
    root.render(
      <RegistryContext.Provider value={registry}>
        <UploadsView pane="pane-1" />
      </RegistryContext.Provider>
    );
    await Promise.resolve();
  });

  drawings.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  return container;
};

/**
 * Draws the view in a new registry, over a stand-in Daemon playing a fixture's scene.
 * @param name - The fixture's name.
 * @returns Where it is drawn, the registry, and the stand-in.
 */
const shown = async (name: string) => {
  const fixture = listFixtures.find((one) => one.name === name);

  if (fixture === undefined) {
    throw new Error(`no fixture of ${name}`);
  }

  const daemon = standIn(fixture.scene);

  const registry = AtomRegistry.make({
    initialValues: [
      [runtime.layer, daemon.layer],
      [galleryShown, fixture.gallery],
    ],
  });

  return { container: await drawn(registry), daemon, registry };
};

/** Takes down every view drawn so far, as closing it does. */
const closed = () => {
  for (const takeDown of drawings.splice(0)) {
    takeDown();
  }
};

/**
 * Waits until the page says something.
 * @param text - What.
 */
const saying = async (text: string) => {
  await vi.waitFor(() => {
    expect(document.body.textContent).toContain(text);
  });
};

/**
 * Presses an element found by a selector anywhere on the page, once it is there.
 * @param selector - The selector.
 * @param text - The text it holds, where several match.
 */
const press = async (selector: string, text?: string) => {
  const found = await vi.waitFor(() => {
    const element = [...document.querySelectorAll<HTMLElement>(selector)].find(
      (one) => text === undefined || one.textContent === text
    );

    expect(element).toBeDefined();

    return element;
  });

  await pressed(found);
};

/**
 * Chooses an action from an Upload's menu.
 * @param name - The Upload's name.
 * @param action - The action.
 */
const chooseFor = async (name: string, action: string) => {
  await press(`button[aria-label="actions for ${name}"]`);
  await press('[role="menuitem"]', action);
};

/**
 * Renames an Upload through its menu and the dialog.
 * @param name - Its name.
 * @param to - The new name.
 */
const renamed = async (name: string, to: string) => {
  await chooseFor(name, "rename");

  const input = await vi.waitFor(() => {
    const found = document.querySelector<HTMLInputElement>(
      `input[aria-label="new name for ${name}"]`
    );

    if (found === null) {
      throw new Error(`no field to rename ${name}`);
    }

    return found;
  });

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, to);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await press("button", "save");
};

/**
 * Types into the search field and presses Enter.
 * @param container - Where the view is drawn.
 * @param text - What to type.
 */
const search = async (container: HTMLElement, text: string) => {
  const input = container.querySelector("input");

  if (input === null) {
    throw new Error("no search field");
  }

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    await Promise.resolve();
  });
};

/**
 * Each list request's query parameters, as an object.
 * @param daemon - The stand-in.
 * @returns Them, in the order asked.
 */
const queriesAsked = (daemon: Parameters<typeof listsAsked>[0]) =>
  listsAsked(daemon).map((query) => Object.fromEntries(new URLSearchParams(query)));

describe(UploadsView, () => {
  afterEach(() => {
    for (const takeDown of drawings.splice(0)) {
      takeDown();
    }

    vi.restoreAllMocks();
  });

  // Every state the development page shows says something, rather than drawing nothing.
  it.each(listFixtures.map(({ name }) => [name]))("draws %s", async (name) => {
    const { container } = await shown(name);

    expect(container.textContent).not.toBe("");
  });

  it("lists the first page, and reads the next when asked", async () => {
    const { daemon } = await shown("more than a page");

    await saying("voice-note.ogg");
    await press("button", "load more");
    await saying("invoice.pdf");

    expect(listsAsked(daemon)).toStrictEqual(["", "?after=0123456789abcd02"]);
  });

  it("keeps the rows shown after a delete while the next page is read from where it now begins", async () => {
    const { container, daemon } = await shown("more than a page");

    await saying("voice-note.ogg");
    await press("button", "load more");
    await saying("invoice.pdf");
    daemon.listing("StallsMore");
    await chooseFor("holiday.jpg", "delete");
    await press('[role="alertdialog"] button', "delete");
    // The first page, read again, ends on build.log, so the next begins after it.
    await vi.waitFor(() => {
      expect(listsAsked(daemon)).toContain("?after=0123456789abcd03");
    });

    // holiday.jpg is gone at once, and the rows after the first page stay.
    expect(
      [...container.querySelectorAll<HTMLTableRowElement>("tbody tr")].map(
        (row) => row.cells[1]?.textContent
      )
    ).toStrictEqual([
      "screen-recording.mp4",
      "voice-note.ogg",
      "build.log",
      "invoice.pdf",
      "a-very-long-name-for-a-photo-taken-on-a-long-walk-by-the-sea-in-the-evening.png",
    ]);
  });

  it("shows what a search with spaces around it found, without reading the pages again", async () => {
    const { container, daemon } = await shown("more than a page");

    await saying("voice-note.ogg");
    await press("button", "load more");
    await saying("invoice.pdf");
    await search(container, " ");

    expect({
      lists: listsAsked(daemon).length,
      rows: container.querySelectorAll("tbody tr").length,
    }).toStrictEqual({ lists: 2, rows: 6 });
  });

  it("goes back to a query without reading it again, and reads it again when the view next opens", async () => {
    const { daemon, registry } = await shown("listed");

    await saying("holiday.jpg");
    await press('[data-choice="sort"] button');
    await press('[role="option"]', "oldest");
    await press('[data-choice="sort"] button');
    await press('[role="option"]', "newest");

    expect(document.body.textContent).not.toContain("loading…");

    const asked = listsAsked(daemon);

    closed();
    await drawn(registry);
    await vi.waitFor(() => {
      expect(listsAsked(daemon)).toHaveLength(3);
    });

    expect({ again: listsAsked(daemon).at(-1), asked }).toStrictEqual({
      again: "",
      asked: ["", "?sort=oldest"],
    });
  });

  it("says the first page failed, and lists it once it is tried again", async () => {
    const { daemon } = await shown("failed");

    await saying("The daemon didn't list your uploads.");
    daemon.listing("Answers");
    await press("button", "try again");
    await saying("holiday.jpg");

    expect(document.body.textContent).not.toContain("didn't list");
  });

  it("asks the daemon for what the search, kind, and sort say, rather than filtering what it read", async () => {
    const { container, daemon } = await shown("listed");

    await saying("holiday.jpg");
    await search(container, "cat");
    await press('[data-choice="kind"] button');
    await press('[role="option"]', "images");
    await press('[data-choice="sort"] button');
    await press('[role="option"]', "largest");

    await vi.waitFor(() => {
      expect(queriesAsked(daemon)).toStrictEqual([
        {},
        { search: "cat" },
        { kind: "image", search: "cat" },
        { kind: "image", search: "cat", sort: "largest" },
      ]);
    });
  });

  it("notes a link copied outside its row, so nothing in the row moves", async () => {
    const written = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();

    const { container } = await shown("listed");

    await saying("holiday.jpg");

    /**
     * What the row draws, but for its menu's button, whose focus and pressed state change.
     * @returns Its cells' markup, and its menu's text.
     */
    const row = () => {
      const drawn = container.querySelector<HTMLTableRowElement>("tr[data-upload]");
      const cells = [...(drawn?.cells ?? [])];

      return [...cells.slice(0, -1).map((cell) => cell.outerHTML), cells.at(-1)?.textContent];
    };

    const before = row();

    await chooseFor("holiday.jpg", "copy link");
    await saying("Copied the link to holiday.jpg.");

    expect({ row: row(), written: written.mock.calls }).toStrictEqual({
      row: before,
      written: [["https://files.example.org/0123456789abcd00/holiday.jpg"]],
    });
  });

  it("asks before deleting, and lists the upload no more once deleted", async () => {
    const { container, daemon } = await shown("listed");

    await saying("build.log");
    await chooseFor("build.log", "delete");
    await saying("Delete build.log?");

    const askedFirst = daemon.asked.some((one) => one.startsWith("DELETE"));

    await press('[role="alertdialog"] button', "delete");
    await vi.waitFor(() => {
      expect(container.querySelector("tbody")?.textContent).not.toContain("build.log");
    });

    expect({
      askedFirst,
      deleted: daemon.asked.filter((one) => one.startsWith("DELETE")),
      lists: listsAsked(daemon).length,
    }).toStrictEqual({
      askedFirst: false,
      deleted: ["DELETE /api/uploads/0123456789abcd03"],
      lists: 2,
    });
  });

  it("takes no second rename or delete of an upload while its rename is unanswered", async () => {
    const { daemon } = await shown("listed");

    await saying("holiday.jpg");
    daemon.holdWrites();
    await renamed("holiday.jpg", "beach.jpg");
    await press('button[aria-label="actions for holiday.jpg"]');

    const disabled = await vi.waitFor(() => {
      const items = [...document.querySelectorAll('[role="menuitem"]')];

      expect(items.length).toBeGreaterThan(0);

      return items.flatMap((item) =>
        item.getAttribute("aria-disabled") === "true" ? [item.textContent] : []
      );
    });

    expect({
      disabled,
      writes: daemon.asked.filter((one) => !one.startsWith("GET")),
    }).toStrictEqual({
      disabled: ["rename", "delete"],
      writes: ["PATCH /api/uploads/0123456789abcd00"],
    });
  });

  it("shows an upload renamed onto an earlier page once, while the page after is read", async () => {
    const { container, daemon } = await shown("more than a page");

    await saying("voice-note.ogg");
    await press('[data-choice="sort"] button');
    await press('[role="option"]', "name");
    await press("button", "load more");
    await saying("voice-note.ogg");
    daemon.listing("StallsMore");
    await renamed("voice-note.ogg", "aa.ogg");
    await saying("aa.ogg");

    const names = [...container.querySelectorAll<HTMLTableRowElement>("tbody tr")].map(
      (row) => row.cells[1]?.textContent
    );

    expect(names.filter((name) => name === "aa.ogg" || name === "voice-note.ogg")).toStrictEqual([
      "aa.ogg",
    ]);
  });

  it("asks nothing it was asking when the view closed, once it opens again", async () => {
    const { registry } = await shown("listed");

    await saying("build.log");
    await chooseFor("build.log", "delete");
    await saying("Delete build.log?");
    closed();
    await drawn(registry);
    await saying("holiday.jpg");

    expect(document.body.textContent).not.toContain("Delete build.log?");
  });

  it("says where uploads are kept and what they take", async () => {
    const { container } = await shown("listed");

    await saying("storage: disk");

    expect(container.querySelector("section > p")?.textContent).toBe(
      "storage: disk · working · 6 uploads · 51 MB"
    );
  });

  it("names the options to set while uploads are off, each opening the settings filtered to it", async () => {
    const { container, registry } = await shown("uploads off");

    await saying("Uploads are off until you set storage.s3.bucket and uploads.publicUrl.");
    // The daemon lists nothing while uploads are off, so the view says nothing of a list.
    expect(container.querySelector("table, ul")).toBeNull();
    expect(container.textContent).not.toContain("No uploads yet");
    await press('button[aria-label="show uploads.publicUrl in settings"]');

    expect(registry.get(optionsFilter)).toBe("uploads.publicUrl");
  });
});
