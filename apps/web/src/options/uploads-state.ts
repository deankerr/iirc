/**
 * The Uploads their view lists, as the core folds them, apart from what reads them.
 *
 * @packageDocumentation
 */
import { initialUploads, reduceUploads } from "@iirc/frontend/uploads";
import type { UploadsEvent } from "@iirc/frontend/uploads";
import { Atom } from "effect/reactivity";
import type { AtomRegistry } from "effect/reactivity";

import { signedIn } from "../sign-in/atoms.ts";

/** The Uploads held, newest first, as the core folds them. */
export const uploadsState = Atom.make(initialUploads).pipe(Atom.keepAlive);

/**
 * Folds one event into the Uploads held, unless the page is signed out, so what signing
 * out forgot stays forgotten whatever lands after it.
 * @param registry - The registry.
 * @param event - What happened.
 */
export const uploadsHappened = (registry: AtomRegistry.AtomRegistry, event: UploadsEvent) => {
  if (event._tag === "Forgotten" || registry.get(signedIn)) {
    registry.set(uploadsState, reduceUploads(registry.get(uploadsState), event));
  }
};
