/**
 * The Uploads view's reads and writes, as atoms. Each page of the list is a read of the
 * Daemon, cached by the query that asked for it, so a search, a kind, or a sort asks the
 * Daemon rather than filtering what was read. Nothing read is copied: the rows are derived
 * from the pages each time they are drawn. The pages, and the storage figure, are read when
 * the view comes to show, and again after each of the Owner's own writes: a rename or a
 * delete here, and a file kept or renamed at a composer. A read that fails, or is not
 * answered within its window, says so, and can be asked again.
 *
 * What the Owner chose of the view, its query, how many pages, the gallery, and which
 * Upload a question is open on, is the page's own state, kept here.
 *
 * @packageDocumentation
 */
import type {
  StorageHealth,
  Upload,
  UploadKind,
  UploadPage,
  UploadSort,
  UploadsQuery,
} from "@iirc/api";
import type { EditFailure } from "@iirc/frontend/uploads";
import { editFailureText } from "@iirc/frontend/uploads";
import { Duration, Effect, Option } from "effect";
import type { Types } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import type { AtomRegistry } from "effect/reactivity";
import { UNSTABLE_ToastQueue as ToastQueue } from "react-aria-components";

import { DaemonClient } from "../app/daemon-client.ts";
import { runtime } from "../app/runtime.ts";
import { signedOut } from "../options/atoms.ts";
import { Waits } from "../timelines/atoms.ts";

/** How long a read of the list or the storage is waited on before it is said to have failed. */
export const readWindow = Duration.seconds(20);

/** What the Owner asked the list to show: the name searched for, one kind or every kind, and the order. */
export interface ListQuery {
  readonly search: string;
  readonly kind: UploadKind | undefined;
  readonly sort: UploadSort;
}

/** Every Upload, newest first. */
const everyUpload: ListQuery = { kind: undefined, search: "", sort: "newest" };

/**
 * The list request for a page of a query: only the parameters it sets, so two queries that
 * ask for the same Uploads are one read.
 * @param query - The query.
 * @param after - Where the page begins, as the page before gave it, or none for the first.
 * @returns The request's query parameters.
 */
const requestOf = (query: ListQuery, after: string | undefined): UploadsQuery => {
  const search = query.search.trim();
  const request: Types.Mutable<UploadsQuery> = {};

  if (search !== "") {
    request.search = search;
  }

  if (query.kind !== undefined) {
    request.kind = query.kind;
  }

  if (query.sort !== "newest") {
    request.sort = query.sort;
  }

  if (after !== undefined) {
    request.after = after;
  }

  return request;
};

/** What the Owner asked of the list. */
export const listQuery = Atom.make(everyUpload).pipe(Atom.keepAlive);

/** How many pages of the query the list shows, which starts at one for each new query. */
const pagesAsked = Atom.make(1).pipe(Atom.keepAlive);

/** What the search field holds, which becomes the query's search once the Owner pauses or presses Enter. */
export const searchTyped = Atom.make("").pipe(Atom.keepAlive);

/** Whether the Uploads show as a gallery of thumbnails rather than a table. */
export const galleryShown = Atom.make(false).pipe(Atom.keepAlive);

/**
 * How many times the Owner wrote to the Uploads, or asked a failed read again: every read
 * here depends on it, so changing it reads them again.
 */
const readsAsked = Atom.make(0).pipe(Atom.keepAlive);

/**
 * Reads the list and the storage figure again, as after a write of the Owner's own.
 * @param registry - The registry.
 */
export const readAgain = (registry: AtomRegistry.AtomRegistry) => {
  registry.set(readsAsked, registry.get(readsAsked) + 1);
};

/**
 * Sets what the list is asked for, which starts it again from one page when it changed.
 * @param registry - The registry.
 * @param change - What changed of the query.
 */
const asked = (registry: AtomRegistry.AtomRegistry, change: Partial<ListQuery>) => {
  const was = registry.get(listQuery);
  const now = { ...was, ...change };

  // Spaces around a search ask for the same Uploads, so they keep the pages shown.
  if (now.search.trim() !== was.search.trim() || now.kind !== was.kind || now.sort !== was.sort) {
    registry.set(listQuery, now);
    registry.set(pagesAsked, 1);
  }
};

/**
 * Keeps what the Owner typed in the search field, and searches for it once they pause. A
 * call made before the pause ends replaces the one waiting.
 */
export const typeSearch = runtime
  .fn((text: string, get) =>
    Effect.gen(function* () {
      get.registry.set(searchTyped, text);

      const { debounce } = yield* Waits;

      yield* Effect.sleep(debounce);
      asked(get.registry, { search: text });
    })
  )
  .pipe(Atom.keepAlive);

/** Searches for what the field holds at once, as Enter in it does. */
export const submitSearch = Atom.fnSync((_: undefined, get) => {
  asked(get.registry, { search: get.registry.get(searchTyped) });
}).pipe(Atom.keepAlive);

/** Lists one kind of Upload, or every kind. */
export const chooseKind = Atom.fnSync((kind: UploadKind | undefined, get) => {
  asked(get.registry, { kind });
}).pipe(Atom.keepAlive);

/** Orders the list. */
export const chooseSort = Atom.fnSync((sort: UploadSort, get) => {
  asked(get.registry, { sort });
}).pipe(Atom.keepAlive);

/** Shows one page more of the query. */
export const showMore = Atom.fnSync((_: undefined, get) => {
  get.registry.set(pagesAsked, get.registry.get(pagesAsked) + 1);
}).pipe(Atom.keepAlive);

/** Why a read failed: the Daemon did not answer as asked, or the sign-in was refused. */
type ReadFailure = { readonly _tag: "NotRead" } | { readonly _tag: "SignedOut" };

/**
 * Waits for a read for its window, and says why it failed, if it did. A refused sign-in
 * signs the page out.
 * @param registry - The registry.
 * @param read - The read.
 * @returns The read, bounded.
 */
const bounded = <A, E extends { readonly _tag: string }>(
  registry: AtomRegistry.AtomRegistry,
  read: Effect.Effect<A, E>
): Effect.Effect<A, ReadFailure> =>
  read.pipe(
    Effect.timeout(readWindow),
    Effect.catch((error) =>
      error._tag === "Unauthorized"
        ? Effect.sync(() => {
            signedOut(registry);
          }).pipe(Effect.andThen(Effect.fail<ReadFailure>({ _tag: "SignedOut" })))
        : Effect.fail<ReadFailure>({ _tag: "NotRead" })
    )
  );

/**
 * Reads one page of Uploads.
 * @param registry - The registry.
 * @param request - The list request's query parameters.
 * @returns The page.
 */
export const readPage = (registry: AtomRegistry.AtomRegistry, request: UploadsQuery) =>
  Effect.gen(function* () {
    const client = yield* DaemonClient;

    return yield* bounded(registry, client.uploads.list({ query: request }));
  });

/** How long a page of Uploads no longer shown is kept, to show again without a read. */
const pageKept = Duration.minutes(5);

/**
 * A page of Uploads, by its request, kept a while after it stops showing, so going back to
 * a query shows what it read. Asking again marks every page stale, and only those shown
 * are read at once; the rest are read when they next show.
 */
const pageRead = Atom.family((request: UploadsQuery) =>
  runtime
    .atom((get) => {
      get(readsAsked);

      return readPage(get.registry, request);
    })
    .pipe(Atom.setIdleTTL(pageKept))
);

/**
 * What the list shows:
 *
 * - `Loading`: the first page is being read.
 * - `Failed`: the first page could not be read.
 * - `Listed`: the Uploads of every page read, and whether `more` can be shown, is being
 *   read, or failed to be.
 */
export type Listing =
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Failed" }
  | {
      readonly _tag: "Listed";
      readonly uploads: readonly Upload[];
      readonly more: "None" | "More" | "Loading" | "Failed";
    };

/**
 * The Uploads of the pages asked for, each read after the page before it gave where it
 * ends, stopping at the first not yet read or failed.
 */
export const listing = Atom.make((get): Listing => {
  const query = get(listQuery);
  const pages = get(pagesAsked);
  const uploads: Upload[] = [];
  let after: string | undefined = undefined;

  for (let page = 0; page < pages; page += 1) {
    const result: AsyncResult.AsyncResult<UploadPage, unknown> = get(
      pageRead(requestOf(query, after))
    );

    if (!AsyncResult.isSuccess(result)) {
      const stopped = AsyncResult.isFailure(result) ? "Failed" : "Loading";

      if (page === 0) {
        return { _tag: stopped };
      }

      // Read again after a write, a page can begin elsewhere, and is read anew: until it is,
      // the rows shown before after the last one read stay, rather than the list shrinking
      // and growing back.
      const before = Option.getOrUndefined(get.self<Listing>());
      const last = uploads.at(-1)?.id;

      const from =
        before?._tag === "Listed" ? before.uploads.findIndex((one) => one.id === last) : -1;

      // An Upload renamed onto a page read already shows there, not again under its old name.
      const read = new Set(uploads.map((one) => one.id));

      const kept =
        stopped === "Loading" && before?._tag === "Listed" && from !== -1
          ? before.uploads.slice(from + 1).filter((one) => !read.has(one.id))
          : [];

      return { _tag: "Listed", more: stopped, uploads: [...uploads, ...kept] };
    }

    uploads.push(...result.value.uploads);

    if (result.value.next === null) {
      return { _tag: "Listed", more: "None", uploads };
    }

    after = result.value.next;
  }

  return { _tag: "Listed", more: "More", uploads };
});

/** Asks every read that failed again, with the rest. */
export const retryList = Atom.fnSync((_: undefined, get) => {
  readAgain(get.registry);
}).pipe(Atom.keepAlive);

/**
 * The upload store and what it holds, or, while Uploads are off, the options to set first.
 */
export type Storage =
  | { readonly _tag: "Health"; readonly health: StorageHealth }
  | { readonly _tag: "Off"; readonly unsetOptions: readonly string[] };

/** The storage figure, read while the view shows. */
export const storageRead = runtime.atom((get) => {
  get(readsAsked);

  return Effect.gen(function* () {
    const client = yield* DaemonClient;

    return yield* bounded(
      get.registry,
      client.uploads.storage().pipe(
        Effect.map((health): Storage => ({ _tag: "Health", health })),
        Effect.catchTag("UploadsOff", (off) =>
          Effect.succeed<Storage>({ _tag: "Off", unsetOptions: off.unsetOptions })
        )
      )
    );
  });
});

/** A note the view shows for a moment: something done, or something that could not be. */
export interface Note {
  readonly text: string;
  readonly failed: boolean;
}

/** The notes the view shows, one queue for the page. */
export const notes = Atom.make(() => new ToastQueue<Note>({ maxVisibleToasts: 3 })).pipe(
  Atom.keepAlive
);

/** How long a note of something done shows. A failure shows until it is dismissed. */
const noteShown = Duration.seconds(5);

/**
 * Shows a note.
 * @param registry - The registry.
 * @param note - It.
 */
const noted = (registry: AtomRegistry.AtomRegistry, note: Note) => {
  registry.get(notes).add(note, note.failed ? {} : { timeout: Duration.toMillis(noteShown) });
};

/** Copies an Upload's link to the clipboard, and notes that it was, or that the browser refused. */
export const copyLink = runtime
  .fn((upload: Upload, get) =>
    Effect.tryPromise(async () => {
      await navigator.clipboard.writeText(upload.link);
    }).pipe(
      Effect.match({
        onFailure: () => {
          noted(get.registry, {
            failed: true,
            text: "This browser blocked copying the link, so it wasn't copied.",
          });
        },
        onSuccess: () => {
          noted(get.registry, { failed: false, text: `Copied the link to ${upload.name}.` });
        },
      })
    )
  )
  .pipe(Atom.keepAlive);

// A gateway in front of the Daemon answers these when it could not reach it.
const gatewayStatuses: ReadonlySet<number> = new Set([502, 504]);

type RenameError = Effect.Error<ReturnType<typeof DaemonClient.Service.uploads.rename>>;

type DeleteError = Effect.Error<ReturnType<typeof DaemonClient.Service.uploads.delete>>;

/**
 * Why a rename or a delete was not done, from the error's tag and status, never its text.
 * @param error - What the client failed with.
 * @returns Why, or none once the page is signed out.
 */
const editFailureOf = (error: RenameError | DeleteError): EditFailure | "SignedOut" => {
  switch (error._tag) {
    case "Unauthorized": {
      return "SignedOut";
    }

    case "UnknownUpload": {
      return { _tag: "UnknownUpload" };
    }

    case "HttpClientError": {
      return error.reason._tag === "TransportError" ||
        (error.response !== undefined && gatewayStatuses.has(error.response.status))
        ? { _tag: "NoAnswer" }
        : { _tag: "Unexpected" };
    }

    case "CrossOrigin":
    case "InvalidRequest":
    case "SchemaError":
    case "StorageUnavailable": {
      return { _tag: "Unexpected" };
    }

    default: {
      return error satisfies never;
    }
  }
};

/**
 * The Uploads a rename or a delete was sent for and not yet answered. Another is not sent
 * for one of them meanwhile, since the Daemon could take the older last.
 */
export const writing = Atom.make<readonly string[]>([]).pipe(Atom.keepAlive);

/**
 * Notes that a write for an Upload was sent, or answered.
 * @param registry - The registry.
 * @param id - The Upload's id.
 * @param sent - Whether it was sent, rather than answered.
 */
const wrote = (registry: AtomRegistry.AtomRegistry, id: string, sent: boolean) => {
  const others = registry.get(writing).filter((one) => one !== id);

  registry.set(writing, sent ? [...others, id] : others);
};

/**
 * Sends a rename or a delete, unless one is unanswered for the Upload, then reads the list
 * again when it was done, notes why when it was not, and signs the page out when the
 * sign-in was refused.
 * @param registry - The registry.
 * @param upload - The Upload.
 * @param of - What was asked.
 * @param sent - The request.
 * @returns Once answered.
 */
const edit = (
  registry: AtomRegistry.AtomRegistry,
  upload: Upload,
  of: "Rename" | "Delete",
  sent: Effect.Effect<unknown, RenameError | DeleteError>
) =>
  Effect.suspend(() => {
    if (registry.get(writing).includes(upload.id)) {
      return Effect.void;
    }

    wrote(registry, upload.id, true);

    return sent.pipe(
      Effect.match({
        onFailure: (error) => {
          const failure = editFailureOf(error);

          if (failure === "SignedOut") {
            signedOut(registry);
          } else {
            noted(registry, { failed: true, text: editFailureText(failure, upload.name, of) });
          }
        },
        onSuccess: () => {
          readAgain(registry);
        },
      }),
      Effect.ensuring(
        Effect.sync(() => {
          wrote(registry, upload.id, false);
        })
      )
    );
  });

/** Renames an Upload in the list. A name it already has sends nothing. */
export const renameListed = runtime
  .fn(
    ({ name, upload }: { readonly upload: Upload; readonly name: string }, get) =>
      Effect.gen(function* () {
        if (name === upload.name) {
          return;
        }

        const client = yield* DaemonClient;

        yield* edit(
          get.registry,
          upload,
          "Rename",
          client.uploads.rename({ params: { id: upload.id }, payload: { name } })
        );
      }),
    { concurrent: true }
  )
  .pipe(Atom.keepAlive);

/** The Upload the Owner is being asked to confirm deleting, if any. */
export const deleteAsked = Atom.make<Upload | undefined>(undefined).pipe(Atom.keepAlive);

/** The Upload the Owner is renaming, if any. */
export const renameAsked = Atom.make<Upload | undefined>(undefined).pipe(Atom.keepAlive);

/** Deletes the Upload the Owner confirmed deleting, which closes the question. */
export const confirmDelete = runtime
  .fn(
    (_: undefined, get) =>
      Effect.gen(function* () {
        const upload = get.registry.get(deleteAsked);

        if (upload === undefined) {
          return;
        }

        get.registry.set(deleteAsked, undefined);

        const client = yield* DaemonClient;

        yield* edit(
          get.registry,
          upload,
          "Delete",
          client.uploads.delete({ params: { id: upload.id } })
        );
      }),
    { concurrent: true }
  )
  .pipe(Atom.keepAlive);
