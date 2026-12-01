/**
 * The Composer's uploads in every state, for the view's tests and the development page, so
 * each can be looked at without a Daemon: checking, sending before and after the browser
 * said how much was sent, each way a file fails, with and without a retry, kept, kept while
 * a rename is sent and after one failed, the note while uploads are off, and a send held
 * back.
 *
 * @packageDocumentation
 */
import { TimelineId, Upload } from "@iirc/api";
import { initialComposers, reduceComposers } from "@iirc/frontend/composer";
import type { Composers, Place } from "@iirc/frontend/composer";
import { Schema } from "effect";

import { initialUploading } from "./model.ts";
import type { Pending, Stage, UploadFailure, Uploading } from "./model.ts";

/** The composer every fixture draws. */
export const place: Place = Schema.decodeSync(TimelineId)("00000000000002-00000000-00000000");

/** A draft at the composer, as the Owner left it. */
const drafted: Composers = reduceComposers(initialComposers, {
  _tag: "Edited",
  text: "look at this",
  timeline: place,
});

/** Which sides of a kept file's link a space was put on: after a word, before none. */
const spaces = { after: false, before: true };

/** The Upload a kept file holds. */
const upload = Schema.decodeSync(Upload)({
  hasThumbnail: true,
  id: "0123456789abcdef",
  link: "https://files.example.org/0123456789abcdef/holiday.jpg",
  name: "holiday.jpg",
  size: 2_400_000,
  type: "image/jpeg",
  uploadedAt: 1_700_000_000_000,
});

/**
 * One file pending at the composer, at a stage.
 * @param stage - Where it stands.
 * @returns It.
 */
const file = (stage: Stage): Pending => ({
  anchor: 4,
  key: "upload-1",
  name: "holiday.jpg",
  place,
  size: 2_400_000,
  stage,
  type: "image/jpeg",
});

/**
 * One file pending, failed as given.
 * @param failure - Why.
 * @returns What is pending.
 */
const failed = (failure: UploadFailure): Uploading => ({
  ...initialUploading,
  pending: [file({ _tag: "Failed", failure })],
});

/** A state, and the draft it was drawn over. */
export interface Fixture {
  readonly name: string;
  readonly state: Uploading;
  readonly composers: Composers;
}

/** Every state, each with what it shows. */
export const fixtures: readonly Fixture[] = [
  {
    composers: drafted,
    name: "checking",
    state: { ...initialUploading, pending: [file({ _tag: "Checking" })] },
  },
  {
    composers: drafted,
    name: "sending, before the browser said how much",
    state: { ...initialUploading, pending: [file({ _tag: "Sending", progress: undefined })] },
  },
  {
    composers: drafted,
    name: "sending at a percentage",
    state: {
      ...initialUploading,
      pending: [file({ _tag: "Sending", progress: { loaded: 1_008_000, total: 2_400_000 } })],
    },
  },
  {
    composers: drafted,
    name: "over the limit before it was sent",
    state: failed({ _tag: "OverLimit", before: true, maxSize: 1_000_000 }),
  },
  {
    composers: drafted,
    name: "over the limit as the daemon read it",
    state: failed({ _tag: "OverLimit", before: false, maxSize: 1_000_000 }),
  },
  {
    composers: drafted,
    name: "refused",
    state: failed({
      _tag: "Refused",
      reason: "HEIC images can't be shown in most browsers. Send a JPEG instead.",
    }),
  },
  {
    composers: drafted,
    name: "storage unavailable",
    state: failed({ _tag: "StoreUnavailable" }),
  },
  {
    composers: drafted,
    name: "no answer as uploads were asked about",
    state: failed({ _tag: "NoAnswer", sent: false }),
  },
  {
    composers: drafted,
    name: "no answer as it was sent",
    state: failed({ _tag: "NoAnswer", sent: true }),
  },
  { composers: drafted, name: "stalled", state: failed({ _tag: "Stalled" }) },
  { composers: drafted, name: "unexpected answer", state: failed({ _tag: "Unexpected" }) },
  {
    composers: drafted,
    name: "kept",
    state: {
      ...initialUploading,
      pending: [file({ _tag: "Kept", failure: undefined, renaming: false, spaces, upload })],
    },
  },
  {
    composers: drafted,
    name: "kept, while a rename is sent",
    state: {
      ...initialUploading,
      pending: [file({ _tag: "Kept", failure: undefined, renaming: true, spaces, upload })],
    },
  },
  {
    composers: drafted,
    name: "kept, after a rename failed",
    state: {
      ...initialUploading,
      pending: [
        file({ _tag: "Kept", failure: { _tag: "NoAnswer" }, renaming: false, spaces, upload }),
      ],
    },
  },
  {
    composers: drafted,
    name: "uploads off",
    state: { ...initialUploading, notes: new Map([[place, ["uploads.publicUrl"]]]) },
  },
  {
    composers: drafted,
    name: "a send held back",
    state: {
      ...initialUploading,
      held: new Set([place]),
      pending: [file({ _tag: "Sending", progress: { loaded: 600_000, total: 2_400_000 } })],
    },
  },
];
