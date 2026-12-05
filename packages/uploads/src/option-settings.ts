/**
 * Uploads' settings, worked out from their options and their Credentials at each read, so
 * nothing is copied and kept in step.
 *
 * @packageDocumentation
 */
import { Credentials } from "@iirc/credentials";
import { ModuleData } from "@iirc/module-data";
import { Duration, Effect, Layer, Option, Redacted, Stream, Struct } from "effect";

import { UploadsOptions, uploadsCredentials, uploadsScope } from "./options.ts";
import type { UploadsCredentialName, UploadsOptionName } from "./options.ts";
import { UploadSettings } from "./settings.ts";
import type { Settings, StoreSettings } from "./settings.ts";

/** The value of each of Uploads' Credentials that is held. */
export type Revealed = Readonly<Partial<Record<UploadsCredentialName, Redacted.Redacted>>>;

/** What a store still needs before it can be used. */
interface Unset {
  readonly unsetCredentials: UploadsCredentialName[];
  readonly unsetOptions: UploadsOptionName[];
}

const nothingUnset: Unset = { unsetCredentials: [], unsetOptions: [] };

/**
 * The store the options name, or what it still needs, each in the order of its names.
 * @param options - The options.
 * @param directory - Where the disk store keeps Uploads' files.
 * @param revealed - The value of each Credential that is held.
 * @returns The store, or the options and Credentials still unset.
 */
const storeOf = (
  options: UploadsOptions,
  directory: string,
  revealed: Revealed
): StoreSettings | Unset => {
  if (options["storage.type"] === "disk") {
    return { _tag: "Disk", directory };
  }

  const named = {
    "storage.s3.bucket": options["storage.s3.bucket"],
    "storage.s3.endpoint": options["storage.s3.endpoint"],
    "storage.s3.region": options["storage.s3.region"],
  } as const;

  const keys = {
    "storage.s3.accessKeyId": revealed["storage.s3.accessKeyId"],
    "storage.s3.secretAccessKey": revealed["storage.s3.secretAccessKey"],
  } as const;

  const {
    "storage.s3.bucket": bucket,
    "storage.s3.endpoint": endpoint,
    "storage.s3.region": region,
  } = named;

  const { "storage.s3.accessKeyId": accessKeyId, "storage.s3.secretAccessKey": secretAccessKey } =
    keys;

  if (
    accessKeyId === undefined ||
    bucket === undefined ||
    endpoint === undefined ||
    region === undefined ||
    secretAccessKey === undefined
  ) {
    return {
      unsetCredentials: Struct.keys(keys).filter((name) => keys[name] === undefined),
      unsetOptions: Struct.keys(named).filter((option) => named[option] === undefined),
    };
  }

  return {
    _tag: "S3",
    accessKeyId: Redacted.value(accessKeyId),
    bucket,
    endpoint,
    region,
    secretAccessKey,
  };
};

/**
 * The settings the options and Credentials give: Off, naming each option and Credential
 * still unset, until `publicUrl` is set and, when `storage.type` is `s3`, the bucket's
 * options and keys are too; and then On with every other value from the options.
 * @param options - The options.
 * @param directory - Where the disk store keeps Uploads' files.
 * @param revealed - The value of each Credential that is held.
 * @returns The settings.
 */
export const settingsOf = (
  options: UploadsOptions,
  directory: string,
  revealed: Revealed
): Settings => {
  const { publicUrl } = options;
  const store = storeOf(options, directory, revealed);

  if (publicUrl === undefined || !("_tag" in store)) {
    const unset = "_tag" in store ? nothingUnset : store;

    return {
      _tag: "Off",
      unsetCredentials: unset.unsetCredentials,
      unsetOptions: [
        ...unset.unsetOptions,
        ...(publicUrl === undefined ? (["publicUrl"] as const) : []),
      ],
    };
  }

  return {
    _tag: "On",
    expireAfter: Option.map(Option.fromUndefinedOr(options.expireAfter), Duration.days),
    images: { maxEdge: options["images.maxEdge"], process: options["images.process"] },
    listen: Option.fromUndefinedOr(options.listen),
    maxSize: options.maxSize,
    publicUrl,
    store,
  };
};

/**
 * Uploads' settings, over their scope of the module data and of the Credentials. Its
 * changes begin with the settings in force as they are subscribed to, and give one again
 * when an option changes or a Credential is held or forgotten, and it differs from the one
 * before.
 * @param directory - Where the disk store keeps Uploads' files.
 * @returns The Layer.
 */
export const layerUploadSettings = (directory: string) =>
  Layer.effect(UploadSettings)(
    Effect.gen(function* () {
      const data = yield* ModuleData;
      const credentials = yield* Credentials;
      const options = yield* data.scope(uploadsScope, UploadsOptions);
      const secrets = yield* credentials.scope(uploadsScope, uploadsCredentials);

      // A Credential that cannot be read leaves its name counted as unset.
      const reveal = (name: UploadsCredentialName) =>
        secrets.reveal(name).pipe(
          Effect.catchTag("CredentialsUnavailable", (error) =>
            Effect.logWarning("Could not read the bucket's keys.").pipe(
              Effect.annotateLogs({ credential: name, reason: error.reason }),
              Effect.as(Option.none<Redacted.Redacted>())
            )
          ),
          Effect.map(Option.match({ onNone: () => ({}), onSome: (value) => ({ [name]: value }) }))
        );

      // The keys are revealed only where a bucket is used, and let go of with the settings.
      const settingsNow = (now: UploadsOptions) =>
        now["storage.type"] === "disk"
          ? Effect.succeed(settingsOf(now, directory, {}))
          : Effect.all([
              reveal("storage.s3.accessKeyId"),
              reveal("storage.s3.secretAccessKey"),
            ]).pipe(Effect.map(([id, secret]) => settingsOf(now, directory, { ...id, ...secret })));

      return {
        changes: Stream.zipLatest(options.changes, secrets.changes).pipe(
          Stream.mapEffect(([{ value }]) => settingsNow(value)),
          Stream.changes
        ),
        current: options.current.pipe(Effect.flatMap(({ value }) => settingsNow(value))),
      };
    })
  );
