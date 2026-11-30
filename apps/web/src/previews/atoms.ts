/**
 * Previews, as atoms: whether a Timeline shows them, by `ui.previews` and its own choice
 * over it, made for every device; whether its Previews start collapsed; and which Previews
 * the Owner collapsed or expanded, this view's own.
 *
 * @packageDocumentation
 */
import { PreviewsByTimeline } from "@iirc/api";
import type { PreviewsShown, PreviewsStart, TimelineId } from "@iirc/api";
import type { Intent } from "@iirc/frontend/commands";
import { uiShown } from "@iirc/frontend/options";
import { chosenIn, choosing, modeIn, previewsModesOf } from "@iirc/frontend/previews";
import { Effect, Schema } from "effect";
import { Atom } from "effect/reactivity";
import type { AtomRegistry } from "effect/reactivity";

import { DaemonClient } from "../app/daemon-client.ts";
import type { Outcome } from "../options/atoms.ts";
import { optionsState } from "../options/state.ts";
import { previewsStartShown, readShared, uiFailed } from "../options/ui.ts";
import { timelinesState } from "../timelines/atoms.ts";

/** `ui.previews` and each Timeline's own choice over it, as they show with the changes on their way, once read. */
export const previewsModes = Atom.make((get) => previewsModesOf(uiShown(get(optionsState))));

/**
 * Whether a Timeline shows Previews: only where its mode is `on`, which shows media, and
 * not while its mode is unknown.
 */
export const previewsShownIn = Atom.family((timeline: TimelineId) =>
  Atom.make((get) => modeIn(get(previewsModes), timeline) === "on")
);

/**
 * Which Previews the Owner collapsed or expanded, by their link, held here rather than in
 * a row, since a Timeline's rows are drawn again as they scroll back into view, and
 * forgotten when the page is loaded again.
 */
const previewsCollapsed = Atom.make<ReadonlyMap<string, boolean>>(new Map<string, boolean>()).pipe(
  Atom.keepAlive
);

/**
 * Whether a Timeline's Previews start collapsed: where `ui.previews.start` says closed, and in
 * a Direct Message with no choice of its own, so a stranger's media loads only once opened.
 * @param where - `ui.previews.start`, whether the Timeline is a Direct Message, and its own
 *   choice over `ui.previews`, if any.
 * @returns Whether they start collapsed.
 */
export const startsCollapsed = ({
  chosen,
  direct,
  start,
}: {
  readonly chosen: PreviewsShown | undefined;
  readonly direct: boolean;
  readonly start: PreviewsStart;
}): boolean => start === "closed" || (direct && chosen === undefined);

/** Whether a Timeline's Previews start collapsed, as `startsCollapsed` says. */
export const startsCollapsedIn = Atom.family((timeline: TimelineId) =>
  Atom.make((get) =>
    startsCollapsed({
      chosen: chosenIn(get(previewsModes), timeline),
      direct: [...get(timelinesState).networks.values()].some(
        (network) => network.timelines.get(timeline)?.kind === "Direct"
      ),
      start: get(previewsStartShown),
    })
  )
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
