import { describe, expect, it } from "vitest";

import { editFailureText, nameOf, sizeText, thumbnailed } from "./uploads.ts";

describe("a thumbnail", () => {
  it("is drawn for the image types a browser draws, and no other", () => {
    expect(
      [
        "image/png",
        "image/jpeg",
        "image/gif",
        "image/webp",
        "image/avif",
        "IMAGE/PNG",
        "image/svg+xml",
        "image/tiff",
        "video/mp4",
        "application/octet-stream",
      ].map(thumbnailed)
    ).toStrictEqual([true, true, true, true, true, true, false, false, false, false]);
  });
});

describe("a size", () => {
  it("is in decimal units, one decimal under 10 and whole past that", () => {
    expect(
      [0, 999, 1000, 1500, 10_000, 1_260_000, 100_000_000, 999_999, 5e12, 2e15].map(sizeText)
    ).toStrictEqual([
      "0 B",
      "999 B",
      "1.0 KB",
      "1.5 KB",
      "10 KB",
      "1.3 MB",
      "100 MB",
      "1.0 MB",
      "5.0 TB",
      "2000 TB",
    ]);
  });
});

describe("a name typed for an upload", () => {
  it("is the text as typed, of 1 to 1024 code units", () => {
    expect([nameOf("cat.png"), nameOf(" spaced "), nameOf("x".repeat(1024))]).toStrictEqual([
      "cat.png",
      " spaced ",
      "x".repeat(1024),
    ]);
  });

  it("is none when empty or too long", () => {
    expect([nameOf(""), nameOf("x".repeat(1025))]).toStrictEqual([undefined, undefined]);
  });
});

describe("why a rename or a delete did not go as asked, in words", () => {
  it("says the daemon no longer has it", () => {
    expect(editFailureText({ _tag: "UnknownUpload" }, "cat.png", "Delete")).toBe(
      "The daemon no longer has cat.png, so it was not deleted."
    );
  });

  it("says the history could not be written", () => {
    expect(editFailureText({ _tag: "JournalFailed" }, "cat.png", "Rename")).toBe(
      "The daemon could not write its history, so cat.png was not renamed."
    );
  });

  it("says whether it was done is unknown without an answer, or one it could not read", () => {
    expect([
      editFailureText({ _tag: "NoAnswer" }, "cat.png", "Rename"),
      editFailureText({ _tag: "Unexpected" }, "cat.png", "Delete"),
    ]).toStrictEqual([
      "The daemon did not answer, so it's unknown whether cat.png was renamed.",
      "The daemon sent a reply this device could not read, so it's unknown whether cat.png was deleted.",
    ]);
  });
});
