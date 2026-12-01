/**
 * The Uploads view's, as atoms: read while the page is signed in and a Pane shows the
 * Uploads, a page at a time, and forgotten on signing out. The Daemon no longer streams
 * Upload Changes, so what another device does shows only once the list is read again, and it
 * no longer says where an Upload was said, which Uploads are deleted, or whose bytes are
 * gone. An Upload's link is derived from the public URL in force as it is drawn, never
 * held. Renaming and deleting one are sent from here, from the list and from the composer
 * alike, and the Daemon's answer goes to the list at once.
 *
 * @packageDocumentation
 */
import type { UploadId, UploadsQuery } from "@iirc/api";
import { ownerShown } from "@iirc/frontend/options";
import {
  deletedBy,
  initialUploadEdits,
  linkOf,
  reduceUploadEdits,
  uploadOf,
} from "@iirc/frontend/uploads";
import type { EditFailure, Upload, UploadEditsEvent } from "@iirc/frontend/uploads";
import { Clock, Effect } from "effect";
import { Atom } from "effect/reactivity";
import type { AtomRegistry } from "effect/reactivity";

import { DaemonClient } from "../app/daemon-client.ts";
import { runtime } from "../app/runtime.ts";
import { signedIn } from "../sign-in/atoms.ts";
import { retrying, Waits } from "../timelines/atoms.ts";
import { optionsState, signedOut, told, uploadsShown } from "./atoms.ts";
import { uploadsHappened, uploadsState } from "./uploads-state.ts";

/**
 * Whether the deleted Uploads show, which the Uploads held say, so it lives in one place.
 * It changes only when the Owner switches it, so what depends on it is not run again for
 * any other change of the Uploads.
 */
export const deletedShown = Atom.make((get) => get(uploadsState).showDeleted);

/**
 * Whether the Daemon found one Upload's bytes gone, which the Uploads held say, so a row
 * redraws only when its own answer changes, not for any other change of the Uploads.
 */
export const uploadMissing = Atom.family((id: UploadId) =>
  Atom.make((get) => get(uploadsState).missing.has(id))
);

/** What the Owner asked of the Uploads listed, as the core folds it. */
export const uploadEditsState = Atom.make(initialUploadEdits).pipe(Atom.keepAlive);

/** The public URL as it shows, which every Upload's link is made from, or none while unset. */
export const publicUrl = Atom.make(
  (get): string | undefined => ownerShown(get(optionsState))?.options["uploads.publicUrl"]
);

/**
 * Whether the options say no public URL is set, which is not what they say before they are
 * read: then it is not known, and nothing is said of it.
 */
export const publicUrlUnset = Atom.make((get): boolean => {
  const shown = ownerShown(get(optionsState));

  return shown !== undefined && shown.options["uploads.publicUrl"] === undefined;
});

/** The link last copied, which the list says was, while it is still that Upload's link. */
export const copiedLink = Atom.make<string | undefined>(undefined).pipe(Atom.keepAlive);

/**
 * Folds one event into what the Owner asked of the Uploads listed.
 * @param registry - The registry.
 * @param event - What happened.
 */
const edited = (registry: AtomRegistry.AtomRegistry, event: UploadEditsEvent) => {
  registry.set(uploadEditsState, reduceUploadEdits(registry.get(uploadEditsState), event));
};

/** What the Owner asked of an Upload: a new name, or that it be deleted. */
type Edit = { readonly of: "Rename"; readonly name: string } | { readonly of: "Delete" };

/**
 * What a rename or a delete came to: `Done`, with the Upload as it is now, or none when the
 * list does not hold a deleted one, `Failed`, or `SignedOut`, the sign-in refused.
 */
type Edited =
  | { readonly _tag: "Done"; readonly upload: Upload | undefined }
  | { readonly _tag: "Failed"; readonly failure: EditFailure }
  | { readonly _tag: "SignedOut" };

// A gateway in front of the Daemon answers these when it could not reach it.
const gatewayStatuses: ReadonlySet<number> = new Set([502, 504]);

/**
 * A rename or a delete that failed.
 * @param failure - Why.
 * @returns What it came to.
 */
const failed = (failure: EditFailure): Effect.Effect<Edited> =>
  Effect.succeed({ _tag: "Failed", failure });

/**
 * Sends a rename or a delete of an Upload, and says what it came to, from the error's tag
 * and status, never its text. Done, the list takes the Upload as answered at once. A
 * refused sign-in signs the page out.
 * @param registry - The registry.
 * @param id - The Upload.
 * @param edit - What was asked.
 * @returns What it came to.
 */
export const sendEdit = (registry: AtomRegistry.AtomRegistry, id: UploadId, edit: Edit) =>
  Effect.gen(function* () {
    const client = yield* DaemonClient;

    // A delete is answered with nothing, so the Upload held is shown deleted from now.
    const sent =
      edit.of === "Rename"
        ? client.uploads
            .rename({ params: { id }, payload: { name: edit.name } })
            .pipe(Effect.map(uploadOf))
        : client.uploads.delete({ params: { id } }).pipe(
            Effect.andThen(Clock.currentTimeMillis),
            Effect.map((now) => {
              const held = registry.get(uploadsState).uploads.find((one) => one.id === id);

              return held === undefined ? undefined : deletedBy(held, now);
            })
          );

    const answer = yield* sent.pipe(
      Effect.map((upload): Edited => ({ _tag: "Done", upload })),
      Effect.catch((error) => {
        switch (error._tag) {
          case "Unauthorized": {
            return Effect.succeed<Edited>({ _tag: "SignedOut" });
          }

          case "UnknownUpload": {
            return failed({ _tag: error._tag });
          }

          case "HttpClientError": {
            return failed({
              _tag:
                error.reason._tag === "TransportError" ||
                (error.response !== undefined && gatewayStatuses.has(error.response.status))
                  ? "NoAnswer"
                  : "Unexpected",
            });
          }

          case "CrossOrigin":
          case "InvalidRequest":
          case "SchemaError":
          case "StorageUnavailable": {
            return failed({ _tag: "Unexpected" });
          }

          default: {
            return error satisfies never;
          }
        }
      })
    );

    if (answer._tag === "Done" && answer.upload !== undefined) {
      uploadsHappened(registry, { _tag: "Answered", upload: answer.upload });
    }

    if (answer._tag === "SignedOut") {
      signedOut(registry);
    }

    return answer;
  });

/**
 * Sends what the Owner asked of an Upload in the list, and folds in what it came to.
 * @param registry - The registry.
 * @param id - The Upload.
 * @param edit - What was asked.
 * @returns Once answered.
 */
const editFromList = (registry: AtomRegistry.AtomRegistry, id: UploadId, edit: Edit) =>
  Effect.gen(function* () {
    edited(registry, { _tag: "Sent", id, of: edit.of });

    const answer = yield* sendEdit(registry, id, edit);

    if (answer._tag !== "SignedOut") {
      edited(registry, {
        _tag: "Answered",
        failure: answer._tag === "Failed" ? answer.failure : undefined,
        id,
      });
    }
  });

/** Renames an Upload from the list. */
export const renameUpload = runtime
  .fn(
    ({ id, name }: { readonly id: UploadId; readonly name: string }, get) =>
      editFromList(get.registry, id, { name, of: "Rename" }),
    { concurrent: true }
  )
  .pipe(Atom.keepAlive);

/** Chooses whether the deleted Uploads show, which reads the list again from its first page. */
export const showDeleted = Atom.fnSync((shown: boolean, get) => {
  uploadsHappened(get.registry, { _tag: "DeletedShown", shown });
}).pipe(Atom.keepAlive);

/** Asks the Owner to confirm deleting an Upload, which sends nothing yet. */
export const askToDelete = Atom.fnSync((id: UploadId, get) => {
  edited(get.registry, { _tag: "AskedToDelete", id });
}).pipe(Atom.keepAlive);

/** The Owner let the question go, deleting nothing. */
export const closeDelete = Atom.fnSync((_: undefined, get) => {
  edited(get.registry, { _tag: "Closed" });
}).pipe(Atom.keepAlive);

/** Deletes the Upload the Owner confirmed deleting, once, which closes the question. */
export const confirmDelete = runtime
  .fn(
    (_: undefined, get) =>
      Effect.gen(function* () {
        const id = get.registry.get(uploadEditsState).asking;

        if (id !== undefined) {
          yield* editFromList(get.registry, id, { of: "Delete" });
        }
      }),
    { concurrent: true }
  )
  .pipe(Atom.keepAlive);

/**
 * What a read of a page asks, from where it begins.
 * @param after - Where the page begins, or none for the first.
 * @returns The query.
 */
const pageQuery = (after: string | undefined): UploadsQuery =>
  after === undefined ? {} : { after };

/**
 * Reads a page of the Uploads, from where `after` says or from the newest, and folds it in
 * only when the page stayed signed in and kept showing or hiding the deleted as it was
 * asked, the whole time the read took.
 * @param registry - The registry.
 * @param after - Where the page begins, as a page gave it, or none for the first.
 * @returns Once read.
 */
const readPage = (registry: AtomRegistry.AtomRegistry, after: string | undefined) =>
  Effect.gen(function* () {
    const client = yield* DaemonClient;
    const deleted = registry.get(deletedShown);
    let stayed = registry.get(signedIn);

    const page = yield* Effect.acquireUseRelease(
      Effect.sync(() =>
        registry.subscribe(signedIn, (now) => {
          stayed &&= now;
        })
      ),
      () => client.uploads.list({ query: pageQuery(after) }),
      (unsubscribe) => Effect.sync(unsubscribe)
    );

    if (stayed && registry.get(deletedShown) === deleted) {
      // Nothing follows the Uploads any more, so the list is read as far as it was.
      uploadsHappened(registry, {
        _tag: "Paged",
        after,
        page: { next: page.next, through: 0, uploads: page.uploads.map(uploadOf) },
      });
    }
  });

/**
 * While the browser is signed in and a Pane shows the Uploads, reads the first page, unless
 * one was. A refusal signs the page out, and signed out, the Uploads are forgotten. It
 * depends on whether the deleted show, so switching that starts it again. Mounted once.
 */
export const uploadsSync = runtime
  .atom((get) =>
    Effect.gen(function* () {
      const { registry } = get;

      if (!get(signedIn)) {
        uploadsHappened(registry, { _tag: "Forgotten" });
        edited(registry, { _tag: "Forgotten" });
        registry.set(copiedLink, undefined);

        return;
      }

      if (!get(uploadsShown)) {
        return;
      }

      // Read for the dependency alone: the list says what it shows, and this runs again
      // when that changes.
      get(deletedShown);

      const { idle } = yield* Waits;
      const schedule = yield* retrying;

      // Bounded, so a page read that stalls is given up and tried again.
      const first = Effect.suspend(() =>
        registry.get(uploadsState).through === undefined
          ? readPage(registry, undefined).pipe(Effect.timeout(idle))
          : Effect.void
      );

      yield* first.pipe(
        Effect.retry({ schedule, while: (error) => error._tag !== "Unauthorized" }),
        Effect.catchTag("Unauthorized", () =>
          Effect.sync(() => {
            signedOut(registry);
          })
        )
      );
    })
  )
  .pipe(Atom.keepAlive);

/** Reads the next page of the Uploads, after those held, and says in the view if it could not. */
export const moreUploads = runtime
  .fn((_: undefined, get) =>
    Effect.gen(function* () {
      const { next } = get.registry.get(uploadsState);

      if (next === undefined || next === null) {
        return;
      }

      yield* readPage(get.registry, next).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            told(
              get.registry,
              error._tag === "Unauthorized"
                ? { _tag: "SignedOut" }
                : {
                    _tag: "NotDone",
                    message: "The daemon did not load more uploads. Try again.",
                  }
            );
          })
        )
      );
    })
  )
  .pipe(Atom.keepAlive);

/**
 * Copies an Upload's link, made from the public URL in force, to the clipboard, and says
 * it was, or that the browser refused it. Nothing is copied while no public URL is set.
 */
export const copyLink = runtime
  .fn((upload: { readonly id: UploadId; readonly safeName: string }, get) =>
    Effect.gen(function* () {
      // From the public URL in force, never one on its way, which the Daemon may refuse.
      const link = linkOf(
        get.registry.get(optionsState).owner?.options["uploads.publicUrl"],
        upload
      );

      if (link === undefined) {
        return;
      }

      yield* Effect.tryPromise(async () => {
        await navigator.clipboard.writeText(link);
      }).pipe(
        Effect.match({
          onFailure: () => {
            told(get.registry, {
              _tag: "NotDone",
              message: "This browser blocked copying the link, so it wasn't copied.",
            });
          },
          onSuccess: () => {
            get.registry.set(copiedLink, link);
          },
        })
      );
    })
  )
  .pipe(Atom.keepAlive);
