/**
 * Uploads on the wire: an Upload, the questions a Frontend asks about Uploads, the errors it
 * is answered with, and the API group. Safe for a browser: it holds Schemas and nothing that
 * runs. Each Schema is defined here and nowhere else.
 *
 * @packageDocumentation
 */
import { Instant } from "@iirc/client";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import { UploadsCredentialName, UploadsOptionName } from "./options.ts";

export {
  HttpUrl,
  UploadsCredentialName,
  UploadsOptionName,
  UploadsOptions,
  uploadsCredentials,
  uploadsScope,
} from "./options.ts";

/**
 * An Upload's id: 16 lower-case characters of Crockford's base32, 80 random bits, which
 * holds no character a URL would change. It never changes, and its link is found by it.
 */
export const UploadId = Schema.String.check(
  Schema.isPattern(/^[0-9a-hjkmnp-tv-z]{16}$/u, {
    message: "must be 16 lowercase letters and digits, without i, l, o, or u",
  })
).pipe(Schema.brand("UploadId"));

/** The decoded form of {@link UploadId}. */
export type UploadId = typeof UploadId.Type;

/** The most code units a name given to an Upload may have. */
export const uploadNameMaxLength = 1024;

/**
 * A name as the Owner gave it, on upload or rename: any text of 1 to 1024 code units. It is
 * never kept. The service parses it into a {@link SafeName}, which is the only name an
 * Upload has.
 */
export const UploadName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(uploadNameMaxLength)
).annotate({
  description:
    "The file name, such as cat.png. The file type comes from its contents, never from this.",
  identifier: "UploadName",
});

/**
 * An Upload's name: letters, digits, `.`, `_` and `-` only, so it goes into a link and a
 * header unchanged, ending in the extension of the type its bytes were read as. Only the
 * service makes one, so a name that exists is safe.
 */
export const SafeName = Schema.String.check(
  Schema.isPattern(/^[\p{L}\p{N}\p{M}._-]+$/u, {
    message: "must hold only letters, digits, dots, underscores, and dashes",
  })
).pipe(Schema.brand("SafeName"));

/** The decoded form of {@link SafeName}. */
export type SafeName = typeof SafeName.Type;

/** A size, as a whole number of bytes. */
const Bytes = Schema.Int.check(
  Schema.isBetween({ maximum: Number.MAX_SAFE_INTEGER, minimum: 0 })
).annotate({ identifier: "Bytes" });

/**
 * An Upload, as a Frontend reads it.
 *
 * `link` and `expiresAt` are worked out at each read from the options in force, so changing
 * `publicUrl` or `expireAfter` changes them at once. Everything else is as
 * stored: `type` and `size` describe the bytes the link serves, after any step replaced
 * what was sent.
 */
export const Upload = Schema.Struct({
  /** When it will be deleted, while `expireAfter` is set. */
  expiresAt: Schema.optionalKey(Instant),
  /** Whether `GET /api/uploads/{id}/thumbnail` has an image to give. */
  hasThumbnail: Schema.Boolean,
  id: UploadId,
  /** `<publicUrl>/<id>/<name>`, which anyone can open. */
  link: Schema.String,
  name: SafeName,
  size: Bytes,
  /** The media type read from the bytes, such as `image/jpeg`, never from the name. */
  type: Schema.String,
  uploadedAt: Instant,
});

/** The decoded form of {@link Upload}. */
export type Upload = typeof Upload.Type;

/**
 * What an Upload broadly is, from its type: what a kind filter selects, and what decides
 * whether a browser shows it in place. `file` is everything that is none of the others.
 */
export const UploadKind = Schema.Literals(["image", "video", "audio", "text", "file"]);

/** The decoded form of {@link UploadKind}. */
export type UploadKind = typeof UploadKind.Type;

/** The order a page of Uploads is in. */
export const UploadSort = Schema.Literals(["newest", "oldest", "largest", "name"]);

/** The decoded form of {@link UploadSort}. */
export type UploadSort = typeof UploadSort.Type;

/** How many Uploads a page holds at most, and when `limit` is left out. */
export const pageLimit = { default: 100, maximum: 500 } as const;

/**
 * Where the next page begins, as a page gave it in `next`. A Frontend reads nothing into
 * it, and it means something only with the same search, kind and sort it was given for.
 */
export const UploadsCursor = Schema.String.check(Schema.isMinLength(1)).annotate({
  description: "Where the next page of uploads begins, as a page gave it in `next`.",
  identifier: "UploadsCursor",
});

/**
 * Which Uploads to list: those whose name holds `search`, whatever its case, of one `kind`,
 * in the order `sort` names (newest first when left out), after `after`, up to `limit`.
 */
export const UploadsQuery = Schema.Struct({
  after: Schema.optionalKey(UploadsCursor),
  kind: Schema.optionalKey(UploadKind),
  limit: Schema.optionalKey(
    Schema.FiniteFromString.check(
      Schema.isInt(),
      Schema.isBetween({ maximum: pageLimit.maximum, minimum: 1 })
    )
  ),
  search: Schema.optionalKey(Schema.String),
  sort: Schema.optionalKey(UploadSort),
});

/** The decoded form of {@link UploadsQuery}. */
export type UploadsQuery = typeof UploadsQuery.Type;

/** A page of Uploads, and where the next begins, or `null` when none follows. */
export const UploadPage = Schema.Struct({
  next: Schema.NullOr(UploadsCursor),
  uploads: Schema.Array(Upload),
});

/** The decoded form of {@link UploadPage}. */
export type UploadPage = typeof UploadPage.Type;

/**
 * Whether Uploads are on. `Off` names each option and each secret that must be set before they are, and
 * `On` gives the largest file accepted, so a Frontend can refuse one before sending it.
 */
export const UploadsStatus = Schema.TaggedUnion({
  Off: {
    unsetCredentials: Schema.Array(UploadsCredentialName),
    unsetOptions: Schema.Array(UploadsOptionName),
  },
  On: { maxSize: Bytes },
});

/** The decoded form of {@link UploadsStatus}. */
export type UploadsStatus = typeof UploadsStatus.Type;

/**
 * What a probe of the upload store found: a small file was put, read back and deleted, or
 * one of those failed, for the `reason` given.
 */
export const StoreProbe = Schema.TaggedUnion({
  Reachable: {},
  Unreachable: { reason: Schema.String },
});

/**
 * The upload store in use, whether it works, and how much the Uploads take. The count and
 * the bytes come from the Uploads' rows, so they are known even when the store is not
 * reachable.
 */
export const StorageHealth = Schema.Struct({
  probe: StoreProbe,
  store: Schema.Literals(["disk", "s3"]),
  /** The sizes of every Upload, summed. Thumbnails are not counted. */
  totalBytes: Bytes,
  uploadCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

/** The decoded form of {@link StorageHealth}. */
export type StorageHealth = typeof StorageHealth.Type;

/**
 * Uploads are off, since `unsetOptions` names options and `unsetCredentials` secrets that
 * are not set, so nothing was read or kept. Asking again once they are set succeeds: a 409.
 */
export class UploadsOff extends Schema.TaggedError<UploadsOff, { readonly brand: unique symbol }>()(
  "UploadsOff",
  {
    unsetCredentials: Schema.Array(UploadsCredentialName),
    unsetOptions: Schema.Array(UploadsOptionName),
  },
  { httpApiStatus: 409 }
) {}

/**
 * The body passed `maxSize` bytes, `maxSize` when it began, so it was cut off there
 * and nothing was kept: a 413.
 */
export class UploadTooLarge extends Schema.TaggedError<
  UploadTooLarge,
  { readonly brand: unique symbol }
>()("UploadTooLarge", { maxSize: Bytes }, { httpApiStatus: 413 }) {}

/**
 * Why a file is one iirc will not host: `Empty`, it has no bytes, `UnsupportedType`, it is of
 * a media type iirc neither hosts nor converts, `TooManyPixels`, an image of more than
 * `maxPixels`, or `Unreadable`, an image its decoder cannot read. A Frontend says each in
 * its own words.
 */
export const UploadRefusal = Schema.TaggedUnion({
  Empty: {},
  TooManyPixels: { maxPixels: Schema.Int },
  Unreadable: {},
  UnsupportedType: { type: Schema.String },
});

/** The decoded form of {@link UploadRefusal}. */
export type UploadRefusal = typeof UploadRefusal.Type;

/**
 * The file is one iirc will not host, as `reason` says. Nothing was kept, and sending the
 * same bytes again is refused again: a 422.
 */
export class UploadRefused extends Schema.TaggedError<
  UploadRefused,
  { readonly brand: unique symbol }
>()("UploadRefused", { reason: UploadRefusal }, { httpApiStatus: 422 }) {}

/** No Upload has this id, or the one that had it was deleted or expired: a 404. */
export class UnknownUpload extends Schema.TaggedError<
  UnknownUpload,
  { readonly brand: unique symbol }
>()("UnknownUpload", {}, { httpApiStatus: 404 }) {}

/**
 * The upload store could not be reached or refused what was asked, as `reason` says, so
 * nothing was kept or changed. Asking again may succeed: a 503.
 */
export class StorageUnavailable extends Schema.TaggedError<
  StorageUnavailable,
  { readonly brand: unique symbol }
>()("StorageUnavailable", { reason: Schema.String }, { httpApiStatus: 503 }) {}

/** The bytes of a file or a thumbnail, served with the link's safety headers. */
const Served = HttpApiSchema.StreamUint8Array({ contentType: "application/octet-stream" });

/**
 * Uploads: a file's bytes as the raw body, with no multipart, whatever its `Content-Type`,
 * which is never read, answered with its Upload; a page of Uploads, searched, filtered and
 * sorted; one Upload by its id; renaming and deleting one; its bytes and its thumbnail, on
 * the API's own origin; whether Uploads are on; and whether the upload store works.
 *
 * The group names no middleware, so the API that adds it decides who may ask.
 */
export class UploadsGroup extends HttpApiGroup.make("uploads").add(
  HttpApiEndpoint.post("upload", "/uploads", {
    error: [UploadsOff, UploadTooLarge, UploadRefused, StorageUnavailable],
    payload: HttpApiSchema.StreamUint8Array({ contentType: "application/octet-stream" }),
    query: { name: Schema.optionalKey(UploadName) },
    success: Upload,
  }),
  HttpApiEndpoint.get("list", "/uploads", { query: UploadsQuery, success: UploadPage }),
  HttpApiEndpoint.get("status", "/uploads/status", { success: UploadsStatus }),
  HttpApiEndpoint.get("storage", "/uploads/storage", {
    error: UploadsOff,
    success: StorageHealth,
  }),
  HttpApiEndpoint.get("get", "/uploads/:id", {
    error: UnknownUpload,
    params: { id: UploadId },
    success: Upload,
  }),
  HttpApiEndpoint.patch("rename", "/uploads/:id", {
    error: UnknownUpload,
    params: { id: UploadId },
    payload: Schema.Struct({ name: UploadName }),
    success: Upload,
  }),
  HttpApiEndpoint.delete("delete", "/uploads/:id", {
    error: [UnknownUpload, StorageUnavailable],
    params: { id: UploadId },
    success: HttpApiSchema.NoContent,
  }),
  HttpApiEndpoint.get("file", "/uploads/:id/file", {
    error: [UnknownUpload, StorageUnavailable],
    params: { id: UploadId },
    success: Served,
  }),
  HttpApiEndpoint.get("thumbnail", "/uploads/:id/thumbnail", {
    error: [UnknownUpload, StorageUnavailable],
    params: { id: UploadId },
    success: Served,
  })
) {}
