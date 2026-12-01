/**
 * What a failed call to a bucket says about the key it named, decided by the failure's
 * code alone, so the S3 adapter holds no decision of its own.
 *
 * @packageDocumentation
 */
import { Option, Schema } from "effect";

/**
 * What a failure means for the key a call named:
 * - `Missing`: the bucket answered that it holds nothing under the key.
 * - `PastTheEnd`: the key is held, but a range was asked for that begins at or past its end.
 * - `Unavailable`: anything else, so nothing is known about the key.
 */
export type BucketFailure =
  | { readonly _tag: "Missing" }
  | { readonly _tag: "PastTheEnd" }
  | { readonly _tag: "Unavailable"; readonly reason: string };

// Bun's S3 errors carry no HTTP status. An `S3Error` carries the `code` of the XML body
// the bucket answered with, or one of Bun's own, such as `ConnectionRefused`, or
// `UnknownError` for an answer with no body, so a decision rests on the code, never the
// message. A HEAD of a key in a bucket that does not exist answers `NoSuchKey` too, which is
// why the adapter decides a key is missing from a GET, whose body says `NoSuchBucket`.
const S3Error = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  name: Schema.Literal("S3Error"),
});

const decodeS3Error = Schema.decodeUnknownOption(S3Error);

/**
 * What a failure of a call to a bucket means for the key it named.
 * @param cause - What the call failed with.
 * @returns What it means.
 */
export const bucketFailureOf = (cause: unknown): BucketFailure =>
  Option.match(decodeS3Error(cause), {
    onNone: () => ({
      _tag: "Unavailable",
      reason: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
    }),
    onSome: ({ code, message }): BucketFailure => {
      switch (code) {
        case "NoSuchKey": {
          return { _tag: "Missing" };
        }

        case "InvalidRange": {
          return { _tag: "PastTheEnd" };
        }

        default: {
          return { _tag: "Unavailable", reason: `${code}: ${message}` };
        }
      }
    },
  });
