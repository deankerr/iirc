/**
 * What the uploads package is told of the options: its settings, worked out from the
 * options in force at each read, so nothing is copied and kept in step.
 *
 * @packageDocumentation
 */
import type { OwnerOptions } from "@iirc/api";
import { UploadSettings } from "@iirc/uploads";
import type { Settings } from "@iirc/uploads";
import { Duration, Effect, Layer, Option, Stream } from "effect";

import { OwnerConfiguration } from "./options.ts";

/**
 * The settings the options give: Off, naming `uploads.publicUrl`, until it is set, and
 * then On with every other value from the options or fixed. Each Upload is kept on disk
 * under the data directory. `storage.s3.*` is not read yet.
 * @param options - The options in force.
 * @param dataDir - The data directory, under which Uploads' files are kept.
 * @returns The settings.
 */
export const settingsOf = (options: OwnerOptions, dataDir: string): Settings => {
  const publicUrl = options["uploads.publicUrl"];

  if (publicUrl === undefined) {
    return { _tag: "Off", unsetOptions: ["uploads.publicUrl"] };
  }

  const expireAfter = options["uploads.expireAfter"];

  return {
    _tag: "On",
    expireAfter: Option.map(Option.fromUndefinedOr(expireAfter), Duration.days),
    images: {
      maxEdge: options["uploads.images.maxEdge"],
      process: options["uploads.images.process"],
    },
    listen: Option.fromUndefinedOr(options["uploads.listen"]),
    maxSize: options["uploads.maxSize"],
    publicUrl,
    store: { _tag: "Disk", directory: `${dataDir}/uploads` },
  };
};

/**
 * The uploads package's settings port, over the options in force. Its changes begin with
 * the settings in force as they are subscribed to, and give one again only when it differs
 * from the one before.
 * @param dataDir - The data directory.
 * @returns The Layer.
 */
export const layerUploadSettings = (dataDir: string) =>
  Layer.effect(UploadSettings)(
    Effect.gen(function* () {
      const owner = yield* OwnerConfiguration;

      return {
        changes: owner.changes.pipe(
          Stream.map(({ options }) => settingsOf(options, dataDir)),
          Stream.changes
        ),
        current: owner.inForce.pipe(Effect.map(({ options }) => settingsOf(options, dataDir))),
      };
    })
  );
