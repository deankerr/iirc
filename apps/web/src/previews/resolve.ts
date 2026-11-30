/**
 * The resolver: a link in, its Preview or nothing out. A link's Preview is worked out by the
 * link rules the first time a Message that holds it is drawn, and kept by link for as long
 * as the page is open, so a link shown again is not worked out again.
 *
 * A link the rules leave to the Daemon has no Preview: nothing reads it yet.
 *
 * @packageDocumentation
 */
import { useAtomValue } from "@effect/atom-react";
import { planOf } from "@iirc/link-rules";
import type { Preview } from "@iirc/link-rules";
import { Atom } from "effect/reactivity";

/** The Preview of a link, by the link, or nothing. */
const previewOf = Atom.family((link: string) =>
  Atom.make((): Preview | undefined => {
    const plan = planOf(link);

    return plan._tag === "Show" ? plan.preview : undefined;
  }).pipe(Atom.keepAlive)
);

/**
 * The Preview of a link.
 * @param link - The link, as a Message holds it.
 * @returns Its Preview, or nothing while it is worked out or when it has none.
 */
export const usePreview = (link: string): Preview | undefined => useAtomValue(previewOf(link));
