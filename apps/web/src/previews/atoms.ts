/**
 * Previews, as atoms: whether a Timeline shows them, by its own choice, made for every
 * device, or else `ui.previews` on this device; and which Previews the Owner collapsed or
 * expanded, this view's own.
 *
 * @packageDocumentation
 */
import { PreviewsByTimeline } from "@iirc/api";
import type { PreviewsShown, TimelineId } from "@iirc/api";
import type { Intent } from "@iirc/frontend/commands";
import { uiShown } from "@iirc/frontend/options";
import { Effect, Schema } from "effect";
import { Atom } from "effect/reactivity";
import type { AtomRegistry } from "effect/reactivity";

import { DaemonClient } from "../app/daemon-client.ts";
import type { Outcome } from "../options/atoms.ts";
import { optionsState } from "../options/state.ts";
import { readShared, uiFailed, uiInEffect } from "../options/ui.ts";

/**
 * Each Timeline's own choice with one Timeline's made, or with none, removed, so it
 * follows `ui.previews`.
 * @param timelines - Each Timeline's own choice, as read.
 * @param timeline - The Timeline.
 * @param mode - Its choice, or none.
 * @returns Each Timeline's own choice now.
 */
export const choosing = (
  timelines: PreviewsByTimeline,
  timeline: TimelineId,
  mode: PreviewsShown | undefined
): PreviewsByTimeline => {
  const { [timeline]: _, ...others } = timelines;

  return mode === undefined ? others : { ...others, [timeline]: mode };
};

/**
 * Each Timeline's own choice over `ui.previews`, as it shows with the changes on their way,
 * and none until the shared options are read.
 */
export const previewsChosen = Atom.make(
  (get) => uiShown(get(optionsState))?.options["previews.conversations"]
);

/**
 * Whether a Timeline shows Previews: where its own choice, which every device shares, is
 * `on`, or, with none, where `ui.previews` on this device is, its override or else the
 * shared one. A Direct Message is no different. Nothing shows before the shared options are
 * read, so no link is asked for that a conversation's choice turns off.
 * @param chosen - Each Timeline's own choice, once read.
 * @param shown - `ui.previews` on this device.
 * @param timeline - The Timeline.
 * @returns Whether it shows them.
 */
const previewsShown = (
  chosen: PreviewsByTimeline | undefined,
  shown: PreviewsShown,
  timeline: TimelineId
): boolean => chosen !== undefined && (chosen[timeline] ?? shown) === "on";

/** Whether a Timeline shows Previews, as `previewsShown` says. */
export const previewsShownIn = Atom.family((timeline: TimelineId) =>
  Atom.make((get) => previewsShown(get(previewsChosen), get(uiInEffect).previews, timeline))
);

/**
 * Which Previews the Owner collapsed or expanded, by their link, held here rather than in
 * a row, since a Timeline's rows are drawn again as they scroll back into view, and
 * forgotten when the page is loaded again.
 */
const previewsCollapsed = Atom.make<ReadonlyMap<string, boolean>>(new Map<string, boolean>()).pipe(
  Atom.keepAlive
);

/** Whether the Owner collapsed the Preview of a link, or expanded it, or neither. */
export const collapsedIn = Atom.family((link: string) =>
  Atom.make((get) => get(previewsCollapsed).get(link))
);

/** Collapses or expands the Preview of a link, everywhere it is shown, for this view alone. */
export const collapsePreview = Atom.fnSync(
  (collapsed: { readonly link: string; readonly collapsed: boolean }, get) => {
    get.registry.set(
      previewsCollapsed,
      new Map(get.registry.get(previewsCollapsed)).set(collapsed.link, collapsed.collapsed)
    );
  }
).pipe(Atom.keepAlive);

const choicesJson = Schema.encodeSync(Schema.toCodecJson(PreviewsByTimeline));

/** A conflict: the shared options were not the ones the choice was made from. */
const conflict = { _tag: "Conflict" } as const;

/**
 * One try at a Timeline's own choice: the options read, the choice made in
 * `ui.previews.conversations`, and the option sent whole, made from the sequence read.
 * @param registry - The registry.
 * @param intent - The Timeline, and its choice or none.
 * @returns What it came to, or a conflict to try again.
 */
const tryChoice = (
  registry: AtomRegistry.AtomRegistry,
  { mode, timeline }: Extract<Intent, { readonly _tag: "ChoosePreviews" }>
) =>
  Effect.gen(function* () {
    const client = yield* DaemonClient;
    const read = yield* readShared(registry);

    yield* client.ui.set({
      params: { option: "previews.conversations" },
      payload: {
        value: choicesJson(choosing(read.options["previews.conversations"], timeline, mode)),
      },
      query: { ifSequence: read.sequence },
    });

    yield* readShared(registry);

    const done: Outcome = { _tag: "Done" };

    return done;
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(error._tag === "UiChanged" ? conflict : uiFailed(error._tag))
    )
  );

/**
 * Makes or removes a Timeline's own choice over `ui.previews`, for every device: made from
 * the options read, and made once more from those read again after a conflict, so another
 * Timeline's choice made in between is kept.
 * @param registry - The registry.
 * @param intent - The Timeline, and its choice or none.
 * @returns What it came to.
 */
export const choosePreviews = (
  registry: AtomRegistry.AtomRegistry,
  intent: Extract<Intent, { readonly _tag: "ChoosePreviews" }>
) =>
  Effect.gen(function* () {
    const first = yield* tryChoice(registry, intent);

    if (first._tag !== "Conflict") {
      return first;
    }

    const second = yield* tryChoice(registry, intent);

    return second._tag === "Conflict" ? uiFailed("UiChanged") : second;
  });
