import { describe, expect, it } from "vitest";

import { SafeName, UploadId } from "./contract.ts";
import { answerOf, safety } from "./serving.ts";
import type { ServedFile } from "./serving.ts";

const id = UploadId.make("k3x9abcdefgh7f2q");

const file = (name: string, type: string): ServedFile => ({
  id,
  name: SafeName.make(name),
  size: 10,
  type,
});

const png = file("cat.png", "image/png");

const common = {
  ...safety,
  "accept-ranges": "bytes",
  "cache-control": "no-cache",
  "content-disposition": `inline; filename="cat.png"; filename*=UTF-8''cat.png`,
  etag: `"${id}"`,
};

describe("how a request for a file is answered", () => {
  it("is the whole, with the safety headers and the id as its strong tag", () => {
    expect(answerOf({}, png)).toStrictEqual({
      body: { _tag: "All" },
      headers: common,
      status: 200,
    });
  });

  it("is one part for one range, saying which", () => {
    expect(answerOf({ range: "bytes=2-5" }, png)).toStrictEqual({
      body: { _tag: "Part", range: { end: 6, start: 2 } },
      headers: { ...common, "content-range": "bytes 2-5/10" },
      status: 206,
    });
  });

  it("is unchanged, with no body, for If-None-Match holding the tag", () => {
    expect(answerOf({ "if-none-match": `"${id}"`, range: "bytes=2-5" }, png)).toStrictEqual({
      body: { _tag: "None" },
      headers: common,
      status: 304,
    });
  });

  it("is unsatisfiable, naming the size, for a range past the end", () => {
    expect(answerOf({ range: "bytes=10-" }, png)).toStrictEqual({
      body: { _tag: "None" },
      headers: { ...common, "content-range": "bytes */10" },
      status: 416,
    });
  });

  it("is shown in place for what a browser shows, and downloaded otherwise", () => {
    const dispositions = [
      file("a.png", "image/png"),
      file("a.mp4", "video/mp4"),
      file("a.txt", "text/plain; charset=utf-8"),
      file("a.svg", "image/svg+xml"),
      file("a.pdf", "application/pdf"),
      file("a.html", "text/html; charset=utf-8"),
      file("a.zip", "application/octet-stream"),
    ].map((each) => answerOf({}, each).headers["content-disposition"]?.split(";")[0]);

    expect(dispositions).toStrictEqual([
      "inline",
      "inline",
      "inline",
      "attachment",
      "attachment",
      "attachment",
      "attachment",
    ]);
  });

  it("names a file beyond ASCII in both forms", () => {
    expect(
      answerOf({}, file("Привет.txt", "text/plain; charset=utf-8")).headers["content-disposition"]
    ).toBe(
      `inline; filename="______.txt"; filename*=UTF-8''%D0%9F%D1%80%D0%B8%D0%B2%D0%B5%D1%82.txt`
    );
  });
});
