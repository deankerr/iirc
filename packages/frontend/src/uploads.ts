/**
 * Uploads as a Frontend words them: their sizes, whether a browser draws one in place, a
 * name the Owner typed for one, and why a rename or a delete did not go as asked.
 *
 * @packageDocumentation
 */
import { uploadNameMaxLength } from "@iirc/api";

/** What the Owner asked of an Upload: a new name, or that it be deleted. */
export type Asked = "Rename" | "Delete";

/**
 * Why a rename or a delete did not go as asked, or might not have.
 *
 * - `UnknownUpload`: the Daemon has no such Upload, or it was deleted.
 * - `JournalFailed`: the Daemon could not write its Journal.
 * - `NoAnswer`: the Daemon did not answer, so whether it was done is unknown.
 * - `Unexpected`: the Daemon answered in a way the Frontend could not read.
 */
export type EditFailure =
  | { readonly _tag: "UnknownUpload" }
  | { readonly _tag: "JournalFailed" }
  | { readonly _tag: "NoAnswer" }
  | { readonly _tag: "Unexpected" };

/**
 * A name typed for an Upload, as the contract takes it: the text as typed, of 1 to 1024
 * code units, or none.
 * @param text - The text.
 * @returns The name, or none.
 */
export const nameOf = (text: string): string | undefined =>
  text.length === 0 || text.length > uploadNameMaxLength ? undefined : text;

/**
 * Why a rename or a delete did not go as asked, or might not have, in words.
 * @param failure - Why.
 * @param name - The name the Upload is shown by.
 * @param of - What was asked.
 * @returns The words.
 */
export const editFailureText = (failure: EditFailure, name: string, of: Asked): string => {
  const done = of === "Rename" ? "renamed" : "deleted";

  switch (failure._tag) {
    case "UnknownUpload": {
      return `The daemon no longer has ${name}, so it was not ${done}.`;
    }

    case "JournalFailed": {
      return `The daemon could not write its history, so ${name} was not ${done}.`;
    }

    case "NoAnswer": {
      return `The daemon did not answer, so it's unknown whether ${name} was ${done}.`;
    }

    case "Unexpected": {
      return `The daemon sent a reply this device could not read, so it's unknown whether ${name} was ${done}.`;
    }

    default: {
      return failure satisfies never;
    }
  }
};

/** The image types every browser the Frontend serves can draw. */
const drawable = new Set(["image/avif", "image/gif", "image/jpeg", "image/png", "image/webp"]);

/**
 * Whether an Upload of a type is shown as a thumbnail of its own bytes, which a browser
 * draws only for an image type it knows. Its type was read from its bytes by the Daemon.
 * @param type - The type.
 * @returns Whether it is.
 */
export const thumbnailed = (type: string): boolean => drawable.has(type.toLowerCase());

/** The units of a size past bytes, each 1000 of the one before. */
const units = ["KB", "MB", "GB", "TB"] as const;

/**
 * A size in bytes as text, in decimal units: whole bytes under 1 KB, then one decimal
 * under 10 of a unit and whole numbers past that, such as `512 B`, `1.2 MB`, or `340 KB`.
 * It reads no locale.
 * @param size - The size, in bytes.
 * @returns The text.
 */
export const sizeText = (size: number): string => {
  if (size < 1000) {
    return `${size} B`;
  }

  let value = size / 1000;
  let unit = 0;

  // A value that rounds to 1000 of a unit is 1 of the next.
  while (unit < units.length - 1 && Math.round(value) >= 1000) {
    value /= 1000;
    unit += 1;
  }

  const shown = value < 9.95 ? value.toFixed(1) : Math.round(value).toFixed(0);

  return `${shown} ${units[unit]}`;
};
