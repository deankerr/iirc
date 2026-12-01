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
});
