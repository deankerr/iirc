import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { HttpUrl, ListenAddress, UploadsCredentialName, UploadsOptionName } from "./options.ts";

const all = <T>(length: number, value: T): T[] => Array.from({ length }, () => value);

const readUrl = Schema.decodeUnknownOption(HttpUrl);

const readsUrl = (text: string): string | undefined => {
  const read = readUrl(text);

  return read._tag === "Some" ? read.value : undefined;
};

const takesListen = Schema.is(ListenAddress);

describe("the options uploads read", () => {
  it("are named without their scope", () => {
    expect(UploadsOptionName.literals).toStrictEqual([
      "expireAfter",
      "images.maxEdge",
      "images.process",
      "listen",
      "maxSize",
      "publicUrl",
      "storage.s3.bucket",
      "storage.s3.endpoint",
      "storage.s3.region",
      "storage.type",
    ]);
  });

  it("hold no secret, which uploads name as credentials instead", () => {
    expect(UploadsCredentialName.literals).toStrictEqual([
      "storage.s3.accessKeyId",
      "storage.s3.secretAccessKey",
    ]);
  });

  it("reads any spelling of an http or https URL as the one form the URL writes, with its path", () => {
    expect(
      [
        "https://files.example.com",
        "https://files.example.com/",
        "HTTPS://Files.Example.com",
        "https://files.example.com:443",
        "https://files.example.com:443/",
        "https://s3.us-east-1.amazonaws.com/",
        "http://localhost:9000/",
        "http://localhost:80/",
        "https://files.example.com/uploads/",
        "https://files.example.com/uploads",
        "http://127.0.0.1:9000/bucket/links/",
        "https://files.example.com/a/./b/../c",
      ].map((each) => readsUrl(each))
    ).toStrictEqual([
      "https://files.example.com",
      "https://files.example.com",
      "https://files.example.com",
      "https://files.example.com",
      "https://files.example.com",
      "https://s3.us-east-1.amazonaws.com",
      "http://localhost:9000",
      "http://localhost",
      "https://files.example.com/uploads",
      "https://files.example.com/uploads",
      "http://127.0.0.1:9000/bucket/links",
      "https://files.example.com/a/c",
    ]);
  });

  it("writes a URL it read as it was read, so what is stored is what the Schema reads again", () => {
    const written = ["https://x.example:443", "https://files.example.com/uploads/"].map((each) =>
      Schema.encodeSync(HttpUrl)(Schema.decodeSync(HttpUrl)(each))
    );

    expect([written, written.map((each) => readsUrl(each))]).toStrictEqual([
      ["https://x.example", "https://files.example.com/uploads"],
      ["https://x.example", "https://files.example.com/uploads"],
    ]);
  });

  it("takes a listener's address as host:port, with an IPv6 host in brackets", () => {
    expect(
      [
        "127.0.0.1:7668",
        "localhost:80",
        "localhost.:7668",
        "[::1]:7668",
        "[2001:db8::1]:443",
        "[::ffff:1.2.3.4]:80",
        "0.0.0.0:80",
        "uploads.example.com:443",
        "files.example.com:65535",
        "a-b.example:1",
      ].map((each) => takesListen(each))
    ).toStrictEqual(all(10, true));
  });
});
