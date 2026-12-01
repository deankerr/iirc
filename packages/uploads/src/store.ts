/**
 * The upload store port: keeps bytes under a key. It knows nothing of Uploads, names, types
 * or links, and an adapter of it holds no decision of its own.
 *
 * @packageDocumentation
 */
import { Context, Schema } from "effect";
import type { Effect, Stream } from "effect";

/**
 * Part of what a key holds, from `start` up to but not including `end`, as `Blob.slice`
 * takes it. Both are whole numbers, and `start` is at most `end`.
 */
export interface ByteRange {
  readonly start: number;
  readonly end: number;
}

/** The store confirmed it holds nothing under the key. */
export class StoreMissing extends Schema.TaggedError<
  StoreMissing,
  { readonly brand: unique symbol }
>()("StoreMissing", {}) {}

/**
 * The store could not be reached, refused what was asked, or failed in any other way, so
 * nothing is known about what it holds. Never a sign that bytes are missing.
 */
export class StoreUnavailable extends Schema.TaggedError<
  StoreUnavailable,
  { readonly brand: unique symbol }
>()("StoreUnavailable", { reason: Schema.String }) {}

/** Where the Uploads' bytes are kept: a directory, or a bucket. */
export class UploadStore extends Context.Service<
  UploadStore,
  {
    /**
     * Keeps the bytes a stream gives under a key, replacing what was there. The stream is
     * run once. All or nothing: when the stream fails, the store fails, or the put is
     * interrupted, nothing is readable under the key that was not there before.
     */
    readonly put: <E>(
      key: string,
      bytes: Stream.Stream<Uint8Array, E>
    ) => Effect.Effect<void, E | StoreUnavailable>;
    /**
     * The bytes under a key, or one range of them, clamped to what is held. Whether they
     * are held is decided before any byte flows.
     */
    readonly read: (
      key: string,
      range?: ByteRange
    ) => Effect.Effect<
      Stream.Stream<Uint8Array, StoreUnavailable>,
      StoreMissing | StoreUnavailable
    >;
    /** Stops holding the bytes under a key. Deleting what is not held succeeds. */
    readonly delete: (key: string) => Effect.Effect<void, StoreUnavailable>;
  }
>()("@iirc/uploads/UploadStore") {}
