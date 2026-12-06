import { Result } from "effect";
import { describe, expect, it } from "vitest";

import ergoFeatures from "../../../../../fixtures/transcripts/ergo/first-features.irc?raw";
import ergoFloor from "../../../../../fixtures/transcripts/ergo/floor.irc?raw";
import ngircdFeatures from "../../../../../fixtures/transcripts/ngircd/first-features.irc?raw";
import ngircdFloor from "../../../../../fixtures/transcripts/ngircd/floor.irc?raw";
import { parse, print } from "./transcript.ts";
import type { Item } from "./transcript.ts";

const fixtures = [
  ["ergo/first-features", ergoFeatures],
  ["ergo/floor", ergoFloor],
  ["ngircd/first-features", ngircdFeatures],
  ["ngircd/floor", ngircdFloor],
] as const;

const bytes = (text: string) => new TextEncoder().encode(text);

const items = (text: string): readonly Item[] => Result.getOrThrow(parse(text));

describe("the committed fixtures", () => {
  it.each(fixtures)("%s names Credentials and never holds one", (_name, text) => {
    const sent = items(text).flatMap((item) =>
      item._tag === "Sent" ? [new TextDecoder().decode(item.bytes)] : []
    );

    expect(
      sent.filter((line) => /^(?:AUTHENTICATE|PASS) /u.test(line) && line !== "AUTHENTICATE PLAIN")
    ).toStrictEqual([]);
  });
});

describe("byte order marks", () => {
  const bom = [0xef, 0xbb, 0xbf];

  it.each([
    ["a leading BOM", "Received", [...bom, 0x50, 0x49, 0x4e, 0x47], "<<\\ \\xef\\xbb\\xbfPING"],
    [
      "an embedded BOM",
      "Sent",
      [...bytes("PRIVMSG #iirc :a"), ...bom, 0x62],
      ">>\\ PRIVMSG #iirc :a\\xef\\xbb\\xbfb",
    ],
    [
      "a BOM beside a control byte",
      "Received",
      [...bom, ...bytes(":a PRIVMSG #b :\u0001x"), ...bom],
      "<<\\ \\xef\\xbb\\xbf:a PRIVMSG #b :\\x01x\\xef\\xbb\\xbf",
    ],
  ] as const)("keeps %s, visibly, through a round trip", (_name, tag, raw, line) => {
    const item: Item = { _tag: tag, bytes: Uint8Array.from(raw) };

    expect(print([item])).toBe(`${line}\n`);
    expect(items(print([item]))).toStrictEqual([item]);
  });
});
