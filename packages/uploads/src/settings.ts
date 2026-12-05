/**
 * The settings Uploads run under, which every part of this package reads and none works
 * out.
 *
 * @packageDocumentation
 */
import { Context } from "effect";
import type { Duration, Effect, Option, Redacted, Stream } from "effect";

import type { UploadsCredentialName, UploadsOptionName } from "./options.ts";

/** Where the upload store keeps bytes. */
export type StoreSettings =
  | { readonly _tag: "Disk"; readonly directory: string }
  | {
      readonly _tag: "S3";
      readonly accessKeyId: string;
      readonly bucket: string;
      readonly endpoint: string;
      readonly region: string;
      readonly secretAccessKey: Redacted.Redacted;
    };

/** How an image is treated on upload. */
export interface ImageSettings {
  /** Whether a JPEG, PNG or WebP is re-encoded. A thumbnail is made either way. */
  readonly process: boolean;
  /** The longest edge a re-encoded image may have, in pixels. */
  readonly maxEdge: number;
}

/** Uploads are on: every value they need is present. */
export interface SettingsOn {
  readonly _tag: "On";
  /** How long an Upload lives, or none when Uploads never expire. */
  readonly expireAfter: Option.Option<Duration.Duration>;
  readonly images: ImageSettings;
  /** The link listener's address, as `host:port`, or none when nothing listens for links. */
  readonly listen: Option.Option<string>;
  /** The largest file accepted, in bytes. */
  readonly maxSize: number;
  /** What every link begins with, with no trailing slash. */
  readonly publicUrl: string;
  readonly store: StoreSettings;
}

/**
 * The settings in force. `Off` names each option and each Credential that must be set before
 * Uploads are on.
 * `On` is complete, so no reader checks for a missing value.
 */
export type Settings =
  | {
      readonly _tag: "Off";
      readonly unsetCredentials: readonly UploadsCredentialName[];
      readonly unsetOptions: readonly UploadsOptionName[];
    }
  | SettingsOn;

/** The settings Uploads run under, and each change to them. */
export class UploadSettings extends Context.Service<
  UploadSettings,
  {
    /** The settings in force now. */
    readonly current: Effect.Effect<Settings>;
    /**
     * The settings each time they change, after the ones `current` gave. A read made after
     * a value arrives here already sees it.
     */
    readonly changes: Stream.Stream<Settings>;
  }
>()("@iirc/uploads/UploadSettings") {}
