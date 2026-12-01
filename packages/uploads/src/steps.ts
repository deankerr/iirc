/**
 * The pipeline's steps, in the order an upload passes through them: refuse a HEIC, make an
 * image smaller and strip it by re-encoding it, and make its thumbnail.
 *
 * @packageDocumentation
 */
import { Effect, Option, Schema } from "effect";

import { isAnimated, isLosslessWebp } from "./animation.ts";
import { UploadRefused } from "./contract.ts";
import type { Step } from "./step.ts";

/**
 * The most pixels an image may have before it is decoded: 100 megapixels, well above a
 * phone's 48. `Bun.Image`'s own default lets a 2.5 MB PNG take about 1 GB.
 */
const maxPixels = 100_000_000;

/** The longest edge of a thumbnail, in pixels. */
const thumbnailEdge = 480;

/** The types `Bun.Image` decodes on every platform. */
const decodable = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);

// What `Bun.Image` rejects with: an Error whose `code` says why.
const decodeImageError = Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String }));

/**
 * Runs a `Bun.Image` pipeline to its bytes, off the JavaScript thread.
 * @param image - The pipeline, with its output format set.
 * @returns Its bytes, or the `code` it failed with, such as `ERR_IMAGE_DECODE_FAILED`.
 */
const encoded = (image: Bun.Image) =>
  Effect.tryPromise({
    catch: (error) =>
      Option.match(decodeImageError(error), {
        onNone: () => "unknown",
        onSome: ({ code }) => code,
      }),
    try: async () => await image.bytes(),
  });

/**
 * Sets the format an image is written in: its own, as JPEG at quality 85, PNG, or WebP,
 * lossless when it was.
 * @param image - The pipeline.
 * @param type - The type it was detected as.
 * @param bytes - What it was, to tell a lossless WebP.
 * @returns The pipeline, with its output format set.
 */
const inOwnFormat = (image: Bun.Image, type: string, bytes: Uint8Array) => {
  if (type === "image/jpeg") {
    return image.jpeg({ quality: 85 });
  }

  if (type === "image/png") {
    return image.png();
  }

  return isLosslessWebp(bytes) ? image.webp({ lossless: true }) : image.webp({ quality: 85 });
};

/** Refuses a HEIC or HEIF, which most browsers cannot show and iirc does not convert. */
const refuseHeic: Step = {
  applies: (detected) => detected.type === "image/heic",
  name: "refuse-heic",
  needs: "head",
  run: () =>
    Effect.fail(
      new UploadRefused({
        reason: "HEIC images can't be shown in most browsers. Send a JPEG instead.",
      })
    ),
};

/**
 * Re-encodes a still JPEG, PNG or WebP in its own format, fitted inside `maxEdge` and never
 * enlarged. Re-encoding is what strips its metadata: `Bun.Image` writes no EXIF, XMP or
 * text, keeps the colour profile, and turns a JPEG upright from its EXIF orientation. An
 * animated image is left as it is, since only its first frame would be kept.
 */
const image: Step = {
  applies: (detected, settings) =>
    settings.images.process &&
    (detected.type === "image/jpeg" ||
      detected.type === "image/png" ||
      detected.type === "image/webp"),
  name: "image",
  needs: "bytes",
  run: ({ bytes, detected, settings }) => {
    if (isAnimated(detected.type, bytes)) {
      return Effect.succeed({ outcome: { _tag: "Unchanged" } });
    }

    const { maxEdge } = settings.images;

    const fitted = new Bun.Image(bytes, { maxPixels }).resize(maxEdge, maxEdge, {
      fit: "inside",
      withoutEnlargement: true,
    });

    return encoded(inOwnFormat(fitted, detected.type, bytes)).pipe(
      Effect.map((replaced) => ({
        outcome: { _tag: "Replaced" as const, bytes: replaced, type: detected.type },
      })),
      Effect.mapError(
        (code) =>
          new UploadRefused({
            reason:
              code === "ERR_IMAGE_TOO_MANY_PIXELS"
                ? `The image is larger than ${maxPixels / 1_000_000} megapixels.`
                : "The image can't be read. It may be damaged.",
          })
      )
    );
  },
};

/**
 * Makes one WebP thumbnail fitted inside `thumbnailEdge`, from the first frame of an
 * animated image. A thumbnail that cannot be made is simply not made.
 */
const thumbnail: Step = {
  applies: (detected) => decodable.has(detected.type),
  name: "thumbnail",
  needs: "bytes",
  run: ({ bytes }) =>
    encoded(
      new Bun.Image(bytes, { maxPixels })
        .resize(thumbnailEdge, thumbnailEdge, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 75 })
    ).pipe(
      Effect.map((made) => ({ outcome: { _tag: "Unchanged" as const }, thumbnail: made })),
      Effect.catch((error) =>
        Effect.annotateCurrentSpan("uploads.thumbnail.failed", error).pipe(
          Effect.as({ outcome: { _tag: "Unchanged" as const } })
        )
      )
    ),
};

/** The steps, in the order they run. */
export const steps: readonly Step[] = [refuseHeic, image, thumbnail];
