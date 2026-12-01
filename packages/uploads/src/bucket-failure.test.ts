import { describe, expect, it } from "vitest";

import { bucketFailureOf } from "./bucket-failure.ts";

/**
 * A failure as Bun's S3 client gives it.
 * @param code - The code the bucket, or Bun, gave.
 * @returns The failure.
 */
const s3Error = (code: string) =>
  Object.assign(new Error("as the bucket said"), { code, name: "S3Error" });

// A bucket that cannot be reached, or a wrong name or key, must never read as an Upload
// gone, and a key that is gone must read as gone rather than as storage down.
describe("what a failed call to a bucket means for its key", () => {
  it.each([
    { code: "NoSuchKey", expected: { _tag: "Missing" } },
    { code: "InvalidRange", expected: { _tag: "PastTheEnd" } },
    ...[
      "NoSuchBucket",
      "AccessDenied",
      "InvalidAccessKeyId",
      "SignatureDoesNotMatch",
      "ConnectionRefused",
      "DNSResolveFailed",
      "UnknownError",
    ].map((code) => ({
      code,
      expected: { _tag: "Unavailable", reason: `${code}: as the bucket said` },
    })),
  ])("$code is $expected._tag", ({ code, expected }) => {
    expect(bucketFailureOf(s3Error(code))).toStrictEqual(expected);
  });

  it("is unavailable for a failure that is not the S3 client's, whatever its code", () => {
    expect(
      [Object.assign(new TypeError("fetch failed"), { code: "NoSuchKey" }), "a string thrown"].map(
        bucketFailureOf
      )
    ).toStrictEqual([
      { _tag: "Unavailable", reason: "TypeError: fetch failed" },
      { _tag: "Unavailable", reason: "a string thrown" },
    ]);
  });
});
