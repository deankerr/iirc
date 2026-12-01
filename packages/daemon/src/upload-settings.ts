/**
 * What the uploads package is told of the options: its settings, worked out from the
 * options in force and the Credentials they name at each read, so nothing is copied and
 * kept in step.
 *
 * @packageDocumentation
 */
import type { OwnerOptionName, OwnerOptions } from "@iirc/api";
import type { CredentialName } from "@iirc/protocol/line";
import { Vault } from "@iirc/runtime/vault";
import { UploadSettings } from "@iirc/uploads";
import type { Settings, StoreSettings } from "@iirc/uploads";
import { Duration, Effect, Layer, Option, Redacted, Stream, Struct } from "effect";

import { OwnerConfiguration } from "./options.ts";

/**
 * The store the options name, or the options it still needs, in the order of their names.
 * A bucket's key option counts as unset while the Vault holds no Credential by the name it
 * gives, since a key that cannot be revealed opens nothing.
 * @param options - The options in force.
 * @param dataDir - The data directory, under which the disk store keeps Uploads' files.
 * @param revealed - The value of each Credential the options name that the Vault holds.
 * @returns The store, or the options still unset.
 */
const storeOf = (
  options: OwnerOptions,
  dataDir: string,
  revealed: ReadonlyMap<CredentialName, Redacted.Redacted>
): StoreSettings | OwnerOptionName[] => {
  if (options["storage.type"] === "disk") {
    return { _tag: "Disk", directory: `${dataDir}/uploads` };
  }

  const held = (name: CredentialName | undefined) =>
    name === undefined ? undefined : revealed.get(name);

  const bucket = {
    "storage.s3.accessKeyId": held(options["storage.s3.accessKeyId"]),
    "storage.s3.bucket": options["storage.s3.bucket"],
    "storage.s3.endpoint": options["storage.s3.endpoint"],
    "storage.s3.region": options["storage.s3.region"],
    "storage.s3.secretAccessKey": held(options["storage.s3.secretAccessKey"]),
  } as const;

  const {
    "storage.s3.accessKeyId": accessKeyId,
    "storage.s3.bucket": name,
    "storage.s3.endpoint": endpoint,
    "storage.s3.region": region,
    "storage.s3.secretAccessKey": secretAccessKey,
  } = bucket;

  if (
    accessKeyId === undefined ||
    name === undefined ||
    endpoint === undefined ||
    region === undefined ||
    secretAccessKey === undefined
  ) {
    return Struct.keys(bucket).filter((option) => bucket[option] === undefined);
  }

  return {
    _tag: "S3",
    accessKeyId: Redacted.value(accessKeyId),
    bucket: name,
    endpoint,
    region,
    secretAccessKey,
  };
};

/**
 * The settings the options give: Off, naming each option still unset, until
 * `uploads.publicUrl` is set and, when `storage.type` is `s3`, the bucket's options are
 * too; and then On with every other value from the options or fixed. On disk, each Upload is
 * kept under the data directory.
 * @param options - The options in force.
 * @param dataDir - The data directory.
 * @param revealed - The value of each Credential the options name that the Vault holds.
 * @returns The settings.
 */
export const settingsOf = (
  options: OwnerOptions,
  dataDir: string,
  revealed: ReadonlyMap<CredentialName, Redacted.Redacted>
): Settings => {
  const publicUrl = options["uploads.publicUrl"];
  const store = storeOf(options, dataDir, revealed);

  if (publicUrl === undefined || Array.isArray(store)) {
    return {
      _tag: "Off",
      unsetOptions: [
        ...(Array.isArray(store) ? store : []),
        ...(publicUrl === undefined ? ["uploads.publicUrl"] : []),
      ],
    };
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
    store,
  };
};

/**
 * The uploads package's settings port, over the options in force and the Vault. Its changes
 * begin with the settings in force as they are subscribed to, and give one again only when
 * it differs from the one before. They follow the options alone: a Credential held or let go
 * of is seen at the next read of the settings in force, which every upload and status makes.
 * @param dataDir - The data directory.
 * @returns The Layer.
 */
export const layerUploadSettings = (dataDir: string) =>
  Layer.effect(UploadSettings)(
    Effect.gen(function* () {
      const owner = yield* OwnerConfiguration;
      const vault = yield* Vault;

      // A Credential the Vault cannot give, because it holds none by that name or cannot be
      // read, leaves its option counted as unset.
      const reveal = (name: CredentialName | undefined) =>
        name === undefined
          ? Effect.succeed([])
          : vault.reveal(name).pipe(
              Effect.map((value) => [[name, value] as const]),
              Effect.catchTags({
                CredentialMissing: () => Effect.succeed([]),
                VaultFailed: (error) =>
                  Effect.logWarning("Could not read the vault for the bucket's keys.").pipe(
                    Effect.annotateLogs({ credential: name, reason: error.reason }),
                    Effect.as([])
                  ),
              })
            );

      const settingsNow = (options: OwnerOptions) =>
        options["storage.type"] === "disk"
          ? Effect.succeed(settingsOf(options, dataDir, new Map()))
          : Effect.all([
              reveal(options["storage.s3.accessKeyId"]),
              reveal(options["storage.s3.secretAccessKey"]),
            ]).pipe(Effect.map((held) => settingsOf(options, dataDir, new Map(held.flat()))));

      return {
        changes: owner.changes.pipe(
          Stream.mapEffect(({ options }) => settingsNow(options)),
          Stream.changes
        ),
        current: owner.inForce.pipe(Effect.flatMap(({ options }) => settingsNow(options))),
      };
    })
  );
