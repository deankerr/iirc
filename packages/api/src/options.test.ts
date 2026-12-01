import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  HttpUrl,
  ListenAddress,
  OwnerOptions,
  credentialsNamed,
  ownerCredentialOptions,
  ownerDefaults,
  ownerOptionNames,
} from "./options.ts";

const all = <T>(length: number, value: T): T[] => Array.from({ length }, () => value);

const readUrl = Schema.decodeUnknownOption(HttpUrl);

const readsUrl = (text: string): string | undefined => {
  const read = readUrl(text);

  return read._tag === "Some" ? read.value : undefined;
};

const takesListen = Schema.is(ListenAddress);

describe("the options under away, storage, and uploads", () => {
  it("are named in full, and only the store, the upload limits and image processing start as anything", () => {
    expect({ defaults: ownerDefaults, names: ownerOptionNames }).toStrictEqual({
      defaults: {
        "storage.type": "disk",
        "uploads.images.maxEdge": 2560,
        "uploads.images.process": true,
        "uploads.maxSize": 100_000_000,
      },
      names: [
        "away.after",
        "away.message",
        "storage.s3.accessKeyId",
        "storage.s3.bucket",
        "storage.s3.endpoint",
        "storage.s3.region",
        "storage.s3.secretAccessKey",
        "storage.type",
        "telemetry.otlp.endpoint",
        "uploads.expireAfter",
        "uploads.images.maxEdge",
        "uploads.images.process",
        "uploads.listen",
        "uploads.maxSize",
        "uploads.maxTotal",
        "uploads.publicUrl",
      ],
    });
  });

  it("finds the bucket's keys as Credential options by their Schema, and the Credentials they name", () => {
    expect({
      named: credentialsNamed(
        Schema.decodeSync(OwnerOptions)({
          ...ownerDefaults,
          "storage.s3.bucket": "uploads",
          "storage.s3.secretAccessKey": "bucket-secret",
          "uploads.maxSize": 1,
        })
      ),
      options: ownerCredentialOptions,
    }).toStrictEqual({
      named: new Set(["bucket-secret"]),
      options: ["storage.s3.accessKeyId", "storage.s3.secretAccessKey"],
    });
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

  it("writes a URL it read as it was read, so what is journaled is what the Schema reads again", () => {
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
