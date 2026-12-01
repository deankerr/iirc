import { describe, expect, it } from "vitest";

import { answerOf } from "./uploader.ts";

describe("what the Daemon's answer to a file sent says", () => {
  it("reads UploadTooLarge from its Schema, with the limit, whatever the status's text", () => {
    expect(
      answerOf({ body: JSON.stringify({ _tag: "UploadTooLarge", maxSize: 1024 }), status: 413 })
    ).toStrictEqual({
      _tag: "Failed",
      failure: { _tag: "OverLimit", before: false, maxSize: 1024 },
    });
  });

  it("reads UploadRefused with the daemon's reason, for the Owner to read", () => {
    expect(
      answerOf({
        body: JSON.stringify({ _tag: "UploadRefused", reason: "The file is empty." }),
        status: 422,
      })
    ).toStrictEqual({
      _tag: "Failed",
      failure: { _tag: "Refused", reason: "The file is empty." },
    });
  });
});
