/**
 * A step of the pipeline an upload passes through before it is kept. The steps run in
 * order, each over what the one before left, and each is a span named for it.
 *
 * @packageDocumentation
 */
import type { Effect } from "effect";

import type { UploadKind, UploadRefused } from "./contract.ts";
import type { SettingsOn } from "./settings.ts";

/** What the first bytes of a file say it is. */
export interface Detected {
  readonly kind: UploadKind;
  /** The media type, such as `image/jpeg`, or `application/octet-stream` when unknown. */
  readonly type: string;
}

/** What a step did to the file. */
export type Outcome =
  | { readonly _tag: "Unchanged" }
  /** The file is now these bytes, of this type, and later steps are given them. */
  | { readonly _tag: "Replaced"; readonly bytes: Uint8Array; readonly type: string };

/** What a step answers: what it did to the file, and a thumbnail, when it made one. */
export interface StepResult {
  readonly outcome: Outcome;
  readonly thumbnail?: Uint8Array;
}

/** What a step is given. */
export interface StepInput {
  readonly detected: Detected;
  readonly settings: SettingsOn;
  /** The start of the file when the step needs the `head`, or all of it for `bytes`. */
  readonly bytes: Uint8Array;
}

/** One step of the pipeline. */
export interface Step {
  /** Names the step's span and its line in the log, such as `image`. */
  readonly name: string;
  /**
   * How much of the file the step reads. A file is held in memory only when a step that
   * applies to it needs its `bytes`. Otherwise it streams to the upload store.
   */
  readonly needs: "head" | "bytes";
  /** Whether the step runs for a file, decided from what it was detected as. */
  readonly applies: (detected: Detected, settings: SettingsOn) => boolean;
  /**
   * Runs the step. A file iirc will not host fails with `UploadRefused`, which ends the
   * upload and keeps nothing. Anything else a step cannot do, such as a thumbnail it could
   * not make, is `Unchanged`, never a failure, and a step that needs only the `head` is
   * always `Unchanged`.
   */
  readonly run: (input: StepInput) => Effect.Effect<StepResult, UploadRefused>;
}
