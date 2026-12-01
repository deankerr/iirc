/**
 * The uploads service: everything a caller can do with Uploads. Ids, safe names, type
 * detection, the pipeline, the rows, the upload store, expiry and how a file is served all
 * sit behind it.
 *
 * @packageDocumentation
 */
import { Context } from "effect";
import type { Effect, Option, Stream } from "effect";
import type { Headers, HttpServerResponse } from "effect/http";

import type {
  StorageHealth,
  StorageUnavailable,
  UnknownUpload,
  Upload,
  UploadId,
  UploadPage,
  UploadRefused,
  UploadsOff,
  UploadsQuery,
  UploadsStatus,
  UploadTooLarge,
} from "./contract.ts";

/** Which of an Upload's files to serve: the file its link gives, or its thumbnail. */
export type Variant = "file" | "thumbnail";

/** What the Daemon holds of Uploads. */
export class Uploads extends Context.Service<
  Uploads,
  {
    /** Whether Uploads are on, from the settings in force now. */
    readonly status: Effect.Effect<UploadsStatus>;
    /**
     * Keeps a file and answers its Upload. The body is run once and read no further than
     * `uploads.maxSize`. Its type is read from its bytes, and `fileName`, when given, is
     * parsed into the safe name. Whatever the outcome but success, nothing is kept: no row,
     * no file and no thumbnail.
     */
    readonly upload: <E>(
      body: Stream.Stream<Uint8Array, E>,
      fileName: Option.Option<string>
    ) => Effect.Effect<
      Upload,
      E | UploadsOff | UploadTooLarge | UploadRefused | StorageUnavailable
    >;
    /** A page of the Uploads a query selects, in its order. Empty while Uploads are off. */
    readonly list: (query: UploadsQuery) => Effect.Effect<UploadPage>;
    /** One Upload by its id. */
    readonly get: (id: UploadId) => Effect.Effect<Upload, UnknownUpload>;
    /**
     * Gives an Upload a new name, parsed into the safe name, keeping the extension of its
     * type. Its id is unchanged, so a link already shared still opens.
     */
    readonly rename: (id: UploadId, name: string) => Effect.Effect<Upload, UnknownUpload>;
    /**
     * Removes an Upload for good: its row, its file and its thumbnail. When the store
     * cannot be reached the row stays, so deleting again finishes the job.
     */
    readonly delete: (id: UploadId) => Effect.Effect<void, UnknownUpload | StorageUnavailable>;
    /**
     * The whole HTTP response for an Upload's file or thumbnail, for the API and the link
     * listener alike: the safety headers, a byte range, a conditional request, and whether
     * a browser shows it in place or downloads it are all decided here from the request's
     * headers. An Upload with no thumbnail, or whose bytes the store does not hold, is
     * `UnknownUpload`.
     */
    readonly serve: (
      id: UploadId,
      variant: Variant,
      headers: Headers.Headers
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, UnknownUpload | StorageUnavailable>;
    /**
     * Puts, reads and deletes a small probe in the upload store, and counts the Uploads.
     * An unreachable store is an answer, not a failure.
     */
    readonly storage: Effect.Effect<StorageHealth, UploadsOff>;
  }
>()("@iirc/uploads/Uploads") {}
