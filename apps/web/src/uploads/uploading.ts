/**
 * Uploading from the Composer, as Effects over a registry: the files the Owner added, sent
 * each in a fiber of its own through the `Uploader` port, and what each came to folded back
 * into the model, which puts a kept file's link into the draft where the caret was. Whether
 * Uploads are on is read from the Daemon as the files are added, and again as one is
 * retried, never kept. A file is cancelled by letting it go from what is pending: its fiber
 * sees that and stops, which aborts its request. One whose upload stalls is stopped the
 * same way. A file kept can be renamed until its draft is sent, which puts its new link in
 * the draft in place of the old, or removed from the Message, which takes its link out and
 * leaves the Upload as it is.
 *
 * Each atom here is a thin wrapper over one of these Effects, so a test runs them on its own
 * registry, clock, `Uploader` and Daemon.
 *
 * @packageDocumentation
 */
import type { Upload } from "@iirc/api";
import type { Composers, Place } from "@iirc/frontend/composer";
import { thumbnailed, uploadOf } from "@iirc/frontend/uploads";
import { Effect, Queue, Random, Stream } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";

import { DaemonClient } from "../app/daemon-client.ts";
import { runtime } from "../app/runtime.ts";
import { placeOf } from "../composer/atoms.ts";
import { cancelCompletion } from "../composer/completion-state.ts";
import { composerState } from "../composer/composer-state.ts";
import { composerInput } from "../composer/input.ts";
import { signedOut } from "../options/atoms.ts";
import { uploadsHappened } from "../options/uploads-state.ts";
import { signedIn } from "../sign-in/atoms.ts";
import {
  anchorAdded,
  caretAfter,
  checking,
  cutAt,
  initialUploading,
  reduceUploading,
  relinkedAt,
  removed,
  renamed,
  retryable,
  sending,
  stallWindow,
  uploaded,
} from "./model.ts";
import type { AddedFile, Readiness, RenameFailure, Uploading, UploadingEvent } from "./model.ts";
import { caretAsked, uploadingState } from "./state.ts";
import type { Selection } from "./state.ts";
import { answerOf, uploadUrl, Uploader } from "./uploader.ts";
import type { Answer } from "./uploader.ts";

/**
 * The preview of each file pending that is an image every browser draws, by its key: a URL
 * of its own bytes, read in the page, made as it is added and let go of once it is not
 * pending. A URL of bytes is no plain data, so the model never holds one.
 */
export const previews = Atom.make<ReadonlyMap<string, string>>(new Map()).pipe(Atom.keepAlive);

/**
 * The bytes of each file pending that may yet be sent, by its key, so a retry sends them
 * again without the Owner picking the file again. They are let go of once the file is kept,
 * failed in a way no retry helps, or no longer pending. Bytes are no plain data, so the model never holds them.
 */
const held = Atom.make<ReadonlyMap<string, Blob>>(new Map()).pipe(Atom.keepAlive);

/**
 * Lets go of the preview of each file no longer pending, and of the bytes of each that will
 * not be sent again.
 * @param registry - The registry.
 * @param state - What is pending.
 */
const letGoOfHeld = (registry: AtomRegistry.AtomRegistry, state: Uploading) => {
  const pending = new Set(state.pending.map((one) => one.key));

  const sendable = new Set(
    state.pending
      .filter(
        ({ stage }) =>
          stage._tag === "Checking" ||
          stage._tag === "Sending" ||
          (stage._tag === "Failed" && retryable(stage.failure))
      )
      .map((one) => one.key)
  );

  const shown = registry.get(previews);

  const bytes = registry.get(held);

  if ([...shown.keys()].some((key) => !pending.has(key))) {
    for (const [key, url] of shown) {
      if (!pending.has(key)) {
        URL.revokeObjectURL(url);
      }
    }

    registry.set(previews, new Map([...shown].filter(([key]) => pending.has(key))));
  }

  if ([...bytes.keys()].some((key) => !sendable.has(key))) {
    registry.set(held, new Map([...bytes].filter(([key]) => sendable.has(key))));
  }
};

/**
 * Folds one event into what is pending.
 * @param registry - The registry.
 * @param event - What happened.
 */
const happened = (registry: AtomRegistry.AtomRegistry, event: UploadingEvent) => {
  registry.set(uploadingState, reduceUploading(registry.get(uploadingState), event));
};

/**
 * Waits until a file is no longer to be sent: cancelled, or let go another way.
 * @param registry - The registry.
 * @param key - The file's key.
 * @returns Once it is.
 */
const lettingGo = (registry: AtomRegistry.AtomRegistry, key: string) =>
  AtomRegistry.toStream(registry, uploadingState).pipe(
    Stream.filter((state) => !sending(state).has(key)),
    Stream.take(1),
    Stream.runDrain
  );

/**
 * Waits until none of the files checked together is still checking: each was cancelled, or
 * let go another way, as on signing out.
 * @param registry - The registry.
 * @param keys - The files' keys.
 * @returns Once none is.
 */
const noneChecking = (registry: AtomRegistry.AtomRegistry, keys: readonly string[]) =>
  AtomRegistry.toStream(registry, uploadingState).pipe(
    Stream.filter((state) => {
      const still = checking(state);

      return keys.every((key) => !still.has(key));
    }),
    Stream.take(1),
    Stream.runDrain
  );

/**
 * The selection in a composer's draft once its text changes under it, when the Owner is
 * writing there, each end moved as given, or none. It is read before the text changes.
 * @param registry - The registry.
 * @param place - The composer's place.
 * @param moved - Where a place in the text goes.
 * @returns The selection after, or none.
 */
const selectionAfter = (
  registry: AtomRegistry.AtomRegistry,
  place: Place,
  moved: (at: number) => number
): Selection | undefined => {
  const input = composerInput(document);

  return input !== undefined && document.activeElement === input && placeOf(registry) === place
    ? {
        direction: input.selectionDirection ?? "none",
        end: moved(input.selectionEnd),
        start: moved(input.selectionStart),
      }
    : undefined;
};

/**
 * Sets what the model made of the composers and the files pending, which moved every anchor
 * already, so the composers are not followed again, and, when the draft's text changed,
 * lets go of what was being completed in it and moves the selection, if given.
 * @param registry - The registry.
 * @param step - The composers and what is pending, after.
 * @param place - The composer whose text changed, or none.
 * @param moved - Where a place in that text goes.
 */
const stepped = (
  registry: AtomRegistry.AtomRegistry,
  step: { readonly composers: Composers; readonly state: Uploading },
  place: Place | undefined,
  moved: (at: number) => number
) => {
  const selection = place === undefined ? undefined : selectionAfter(registry, place, moved);

  if (place !== undefined) {
    cancelCompletion(registry);
  }

  registry.set(composerState, step.composers);
  registry.set(uploadingState, step.state);

  if (selection !== undefined) {
    registry.set(caretAsked, { asked: registry.get(caretAsked).asked + 1, selection });
  }
};

/**
 * A file kept: its link goes into its draft, and the selection, when the Owner is writing
 * there, stays where it was in the text around the link, both its ends.
 * @param registry - The registry.
 * @param key - The file's key.
 * @param upload - Its Upload.
 */
const kept = (registry: AtomRegistry.AtomRegistry, key: string, upload: Upload) => {
  const step = uploaded(registry.get(uploadingState), registry.get(composerState), key, upload);
  const { inserted } = step;

  stepped(registry, step, inserted?.place, (at) =>
    inserted === undefined ? at : caretAfter(at, inserted)
  );
};

/**
 * Folds in what a file sent came to.
 * @param registry - The registry.
 * @param key - The file's key.
 * @param answer - What it came to.
 */
const answered = (registry: AtomRegistry.AtomRegistry, key: string, answer: Answer) => {
  switch (answer._tag) {
    case "Kept": {
      kept(registry, key, answer.upload);
      break;
    }

    case "Off": {
      happened(registry, { _tag: "Off", key, missing: answer.missing });
      break;
    }

    case "Failed": {
      happened(registry, { _tag: "Failed", failure: answer.failure, key });
      break;
    }

    case "SignedOut": {
      happened(registry, { _tag: "Dropped", key });
      signedOut(registry);
      break;
    }

    default: {
      answer satisfies never;
    }
  }
};

/** What a file sent came to once nothing more of it was sent for the stall window. */
const stalled: Answer = { _tag: "Failed", failure: { _tag: "Stalled" } };

/**
 * Sends one file being sent, until it is answered, stalls, or is let go, each of which
 * stops the others and aborts its request. Each time the browser says more was sent, the
 * stall window starts again.
 * @param registry - The registry.
 * @param key - The file's key.
 * @returns Once answered, stalled, or let go.
 */
const sendOne = (registry: AtomRegistry.AtomRegistry, key: string) =>
  Effect.gen(function* () {
    const file = registry.get(uploadingState).pending.find((one) => one.key === key);
    const bytes = registry.get(held).get(key);

    if (file === undefined || bytes === undefined) {
      return;
    }

    const uploader = yield* Uploader;
    // How much was sent, each time the browser says more was.
    const progressed = yield* Queue.unbounded<number>();
    let most = 0;

    const sent = uploader
      .send(bytes, uploadUrl(file.name), (loaded, total) => {
        happened(registry, { _tag: "Progressed", key, loaded, total });

        // Only bytes sent show the upload is alive; an event saying no more was is not.
        if (loaded > most) {
          most = loaded;
          Queue.offerUnsafe(progressed, loaded);
        }
      })
      .pipe(
        Effect.map(answerOf),
        Effect.catchTag("NoAnswer", () =>
          Effect.succeed<Answer>({ _tag: "Failed", failure: { _tag: "NoAnswer", sent: true } })
        )
      );

    // `Stream.timeout` times each pull, so it ends once no progress came for the window.
    const stalling = Stream.fromQueue(progressed).pipe(
      Stream.timeout(stallWindow),
      Stream.runDrain,
      Effect.as(stalled)
    );

    const answer = yield* Effect.raceFirst(sent, stalling);

    answered(registry, key, answer);
  }).pipe(Effect.raceFirst(lettingGo(registry, key)));

/**
 * Whether Uploads are on, as the Daemon says now. A refused sign-in signs the page out.
 * @param registry - The registry.
 * @returns Whether they are, or none once signed out.
 */
const readiness = (registry: AtomRegistry.AtomRegistry) =>
  Effect.gen(function* () {
    const client = yield* DaemonClient;

    return yield* client.uploads.status().pipe(
      // A status that never comes would leave the files checking, and their draft held, for
      // good, so it is given up on as an upload is.
      Effect.timeout(stallWindow),
      Effect.map((status): Readiness | undefined => status),
      Effect.catchTag("Unauthorized", () =>
        Effect.sync((): undefined => {
          signedOut(registry);
        })
      ),
      Effect.orElseSucceed((): Readiness => ({ _tag: "NoAnswer" }))
    );
  });

/**
 * Asks the Daemon whether Uploads are on for files checking, and sends each it says to,
 * each in a fiber of its own, so cancelling one stops it alone. While they are off, nothing
 * is sent and the composer notes it. Cancelling every file, or signing out, stops the
 * asking.
 * @param registry - The registry.
 * @param keys - The files' keys.
 * @returns Once each was answered, stalled, or let go.
 */
const checkAndSend = (registry: AtomRegistry.AtomRegistry, keys: readonly string[]) =>
  Effect.gen(function* () {
    const ready = yield* Effect.raceFirst(
      readiness(registry),
      noneChecking(registry, keys).pipe(Effect.as(undefined))
    );

    if (ready === undefined) {
      return;
    }

    happened(registry, { _tag: "Checked", keys, readiness: ready });

    const toSend = sending(registry.get(uploadingState));

    yield* Effect.forEach(
      keys.filter((key) => toSend.has(key)),
      (key) => sendOne(registry, key),
      { concurrency: "unbounded", discard: true }
    );
  });

/** Files the Owner added to a composer, with its caret where it was. */
export interface Adding {
  readonly place: Place;
  /** Where the caret was in the draft's text, as it was then. */
  readonly anchor: number;
  readonly text: string;
  readonly files: readonly File[];
}

/**
 * Adds files to a composer: each is pending at once, checking, its place in the draft fixed
 * as it is added and following every edit from then, and then checked and sent.
 * @param registry - The registry.
 * @param adding - The files, and where.
 * @returns Once each was answered, stalled, or let go.
 */
export const addFilesTo = (
  registry: AtomRegistry.AtomRegistry,
  { anchor, files, place, text }: Adding
) =>
  Effect.gen(function* () {
    if (files.length === 0) {
      return;
    }

    const named: { readonly added: AddedFile; readonly file: File }[] = [];

    for (const file of files) {
      // oxlint-disable-next-line no-await-in-loop -- one key each, in order
      const key = `upload-${yield* Random.nextIntBetween(0, Number.MAX_SAFE_INTEGER)}`;

      named.push({ added: { key, name: file.name, size: file.size, type: file.type }, file });
    }

    registry.set(
      previews,
      new Map([
        ...registry.get(previews),
        ...named.flatMap(({ added, file }) =>
          thumbnailed(added.type) ? [[added.key, URL.createObjectURL(file)] as const] : []
        ),
      ])
    );
    registry.set(
      held,
      new Map([
        ...registry.get(held),
        ...named.map(({ added, file }) => [added.key, file] as const),
      ])
    );
    happened(registry, {
      _tag: "Added",
      // The files are added before anything else happens, so the text is as the caret
      // was read in, and this moves nothing unless the composer changed it meanwhile.
      anchor: anchorAdded(registry.get(composerState), place, anchor, text),
      files: named.map((one) => one.added),
      place,
    });

    yield* checkAndSend(
      registry,
      named.map((one) => one.added.key)
    );
  });

/**
 * Sends a file that failed again, where that could help, with the bytes it was added with
 * and from where it was added: checked whether Uploads are on, then sent.
 * @param registry - The registry.
 * @param key - The file's key.
 * @returns Once answered, stalled, or let go.
 */
export const retryUpload = (registry: AtomRegistry.AtomRegistry, key: string) =>
  Effect.gen(function* () {
    const stage = registry.get(uploadingState).pending.find((one) => one.key === key)?.stage;

    if (stage?._tag !== "Failed" || !retryable(stage.failure) || !registry.get(held).has(key)) {
      return;
    }

    happened(registry, { _tag: "Retried", key });
    yield* checkAndSend(registry, [key]);
  });

// A gateway in front of the Daemon answers these when it could not reach it.
const gatewayStatuses: ReadonlySet<number> = new Set([502, 504]);

/**
 * Why a rename was not done, from the error's tag and status, never its text.
 * @param error - What the client failed with.
 * @returns Why, or none once the page is signed out.
 */
const renameFailureOf = (
  error: Effect.Error<ReturnType<typeof DaemonClient.Service.uploads.rename>>
): RenameFailure | "SignedOut" => {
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
    case "SchemaError": {
      return { _tag: "Unexpected" };
    }

    default: {
      return error satisfies never;
    }
  }
};

/**
 * Renames a file kept, until its draft is sent: its new link goes into the draft in place
 * of the old, wherever the Owner left it, or why it was not renamed is said in its row. A
 * name it already has sends nothing. A refused sign-in signs the page out.
 * @param registry - The registry.
 * @param key - The file's key.
 * @param name - Its new name.
 * @returns Once answered.
 */
export const renameUpload = (registry: AtomRegistry.AtomRegistry, key: string, name: string) =>
  Effect.gen(function* () {
    const stage = registry.get(uploadingState).pending.find((one) => one.key === key)?.stage;

    if (stage?._tag !== "Kept" || stage.upload.name === name) {
      return;
    }

    const client = yield* DaemonClient;

    happened(registry, { _tag: "Renaming", key });

    const answer = yield* client.uploads
      .rename({ params: { id: stage.upload.id }, payload: { name } })
      .pipe(
        Effect.map((upload) => ({ _tag: "Renamed", upload }) as const),
        Effect.catch((error) => Effect.succeed(renameFailureOf(error)))
      );

    if (answer === "SignedOut") {
      signedOut(registry);
    } else if (answer._tag === "Renamed") {
      const step = renamed(
        registry.get(uploadingState),
        registry.get(composerState),
        key,
        answer.upload
      );

      const relink = step.relinked;

      stepped(registry, step, relink?.place, (at) =>
        relink === undefined ? at : relinkedAt(at, relink)
      );
      // The Uploads list, if it holds this one, shows the name the Daemon answered with.
      uploadsHappened(registry, { _tag: "Answered", upload: uploadOf(answer.upload) });
    } else {
      happened(registry, { _tag: "RenameFailed", failure: answer, key });
    }
  });

/**
 * Removes a file kept from its Message: its link is taken out of its draft, and the
 * selection, when the Owner is writing there, stays where it was in the text around it.
 * Nothing is sent to the Daemon, so the Upload and its link stay as they are.
 * @param registry - The registry.
 * @param key - The file's key.
 */
export const removeFromMessage = (registry: AtomRegistry.AtomRegistry, key: string) => {
  const step = removed(registry.get(uploadingState), registry.get(composerState), key);
  const { cut } = step;

  stepped(registry, step, cut?.place, (at) => (cut === undefined ? at : cutAt(at, cut.cuts)));
};

/** Adds files to a composer, and sends them. */
export const addFiles = runtime
  .fn((adding: Adding, get) => addFilesTo(get.registry, adding), { concurrent: true })
  .pipe(Atom.keepAlive);

/** Sends a file that failed again, where that could help. */
export const retry = runtime
  .fn((key: string, get) => retryUpload(get.registry, key), { concurrent: true })
  .pipe(Atom.keepAlive);

/** Renames a file kept, until its draft is sent. */
export const renameKept = runtime
  .fn(
    ({ key, name }: { readonly key: string; readonly name: string }, get) =>
      renameUpload(get.registry, key, name),
    { concurrent: true }
  )
  .pipe(Atom.keepAlive);

/** Cancels a file checking or being sent, which aborts its request, or lets go of one that failed. */
export const dropUpload = Atom.fnSync((key: string, get) => {
  happened(get.registry, { _tag: "Dropped", key });
}).pipe(Atom.keepAlive);

/** Removes a file kept from its Message, leaving its Upload as it is. */
export const removeKept = Atom.fnSync((key: string, get) => {
  removeFromMessage(get.registry, key);
}).pipe(Atom.keepAlive);

/** Lets go of the note under a composer that Uploads are off. */
export const dismissUploadNote = Atom.fnSync((place: Place, get) => {
  happened(get.registry, { _tag: "NoteDismissed", place });
}).pipe(Atom.keepAlive);

/**
 * Lets go of the preview and the bytes of each file once nothing pending needs them,
 * whichever way it went, and, on signing out, of every file pending and every note, which
 * stops each asking and aborts each request, so none comes back on signing in again.
 * Mounted once for the page.
 */
export const uploadsLetGo = Atom.make((get) => {
  if (!get(signedIn)) {
    get.registry.set(uploadingState, initialUploading);
  }

  letGoOfHeld(get.registry, get(uploadingState));
}).pipe(Atom.keepAlive);
