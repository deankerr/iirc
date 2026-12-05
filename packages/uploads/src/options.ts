/**
 * The options Uploads read, as they advertise them: every key of the scope `uploads`, with
 * its description, and with what it starts as where it starts as anything. A key with no
 * `default` is optional, and absent until set. Safe for a browser: it holds Schemas and
 * nothing that runs, so a Frontend may read them to offer each key.
 *
 * @packageDocumentation
 */
import { Effect, Schema, SchemaIssue, SchemaTransformation, Struct } from "effect";

/** What a Frontend reads of a URL the options name, where it is not the right kind of URL. */
const httpUrlMessage =
  "must be an absolute http or https URL, such as https://files.example.com/uploads, with no user, query, or fragment";

// A control character or a space, which the URL parser would strip or encode away.
const hasControlOrSpace = (text: string): boolean => {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.codePointAt(index) ?? 0;

    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }

  return false;
};

/**
 * Reads an absolute `http` or `https` URL, with a host, and with no user, no query, and no
 * fragment, in the form the URL itself writes it: its origin, which has the host in lower
 * case and the default port dropped, then its path with no trailing `/`, so a path may be
 * joined to it with `/` and two spellings of one URL are one text.
 * @param text - The text.
 * @returns The URL in that form, or none if it is not one.
 */
const httpUrlOf = (text: string): string | undefined => {
  if (text.includes("?") || text.includes("#") || hasControlOrSpace(text)) {
    return undefined;
  }

  const url = URL.parse(text);

  if (
    url === null ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.host === "" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    return undefined;
  }

  return `${url.origin}${url.pathname.replace(/\/+$/u, "")}`;
};

const isHttpUrlForm = (text: string): boolean => httpUrlOf(text) === text;

/**
 * An absolute `http` or `https` URL with no user, query, or fragment, such as
 * `https://files.example.com/uploads`. Any spelling of one is read as the URL itself writes
 * it, with the host in lower case, the default port dropped, and no trailing `/`, so a path
 * joins it with `/`, and what is stored is the same for every spelling.
 */
export const HttpUrl = Schema.String.pipe(
  Schema.decodeTo(
    Schema.String.check(Schema.makeFilter((text: string) => isHttpUrlForm(text) || httpUrlMessage)),
    SchemaTransformation.transformEffect<string, string>({
      decode: (text, options) => {
        const url = httpUrlOf(text);

        return url === undefined
          ? Effect.fail(new SchemaIssue.InvalidValue({ message: httpUrlMessage }, text, options))
          : Effect.succeed(url);
      },
      encode: (url) => Effect.succeed(url),
    })
  )
).annotate({ identifier: "HttpUrl" });

/** The decoded form of {@link HttpUrl}. */
export type HttpUrl = typeof HttpUrl.Type;

const isLabel = (label: string): boolean =>
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/u.test(label);

const isIpv4 = (host: string): boolean => {
  const parts = host.split(".");

  return (
    parts.length === 4 &&
    parts.every((part) => /^(?:0|[1-9]\d{0,2})$/u.test(part) && Number(part) <= 255)
  );
};

/**
 * Whether a host is a domain name, with at most one trailing dot, or an IPv4 address in
 * dotted quads, or an IPv6 address in brackets. Nothing is looked up.
 * @param host - The host.
 * @returns Whether it is one.
 */
const isListenHost = (host: string): boolean => {
  if (host.startsWith("[")) {
    const inside = host.slice(1, -1);

    return (
      host.endsWith("]") &&
      /^[0-9A-Fa-f:.]+$/u.test(inside) &&
      inside.includes(":") &&
      URL.canParse(`http://[${inside}]/`)
    );
  }

  const name = host.endsWith(".") ? host.slice(0, -1) : host;
  const labels = name.split(".");

  // A last label of digits only is an address, never a name.
  if (/^\d+$/u.test(labels.at(-1) ?? "")) {
    return isIpv4(name);
  }

  return name.length <= 253 && labels.every(isLabel);
};

/**
 * Whether a text is `host:port`: a host as {@link isListenHost} says, and a port from 1 to
 * 65535 with no leading zero.
 * @param text - The text.
 * @returns Whether it is one.
 */
const isListenAddress = (text: string): boolean => {
  const colon = text.lastIndexOf(":");
  const port = text.slice(colon + 1);

  return (
    colon > 0 &&
    /^[1-9]\d{0,4}$/u.test(port) &&
    Number(port) <= 65_535 &&
    isListenHost(text.slice(0, colon))
  );
};

/**
 * Where a listener listens, as `host:port`: a domain name, which may end with one dot, or an
 * IPv4 address, or an IPv6 address in brackets, and a port from 1 to 65535, such as
 * `127.0.0.1:7668`.
 */
export const ListenAddress = Schema.String.check(
  Schema.makeFilter(
    (text: string) =>
      isListenAddress(text) ||
      "must be host:port, such as 127.0.0.1:7668, with an IPv6 host in brackets"
  )
).annotate({ identifier: "ListenAddress" });

/** The decoded form of {@link ListenAddress}. */
export type ListenAddress = typeof ListenAddress.Type;

/**
 * A bucket's name, as S3 allows: 3 to 63 lower-case letters, digits, `.`, and `-`, starting
 * and ending with a letter or digit.
 */
const BucketName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u, {
    message:
      "must be 3 to 63 lowercase letters, digits, . and -, starting and ending with a letter or digit",
  })
).annotate({ identifier: "BucketName" });

/**
 * A bucket's region: 1 to 64 lower-case letters, digits, and `-`, such as `us-east-1`, or
 * `auto` where the store has no regions of its own.
 */
const RegionName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/u, {
    message: "must be 1 to 64 lowercase letters, digits, and -, such as us-east-1",
  })
).annotate({ identifier: "RegionName" });

/** The least and the most a size in bytes may be: a byte, and the most a number holds exactly. */
const byteCountBounds = { maximum: Number.MAX_SAFE_INTEGER, minimum: 1 } as const;

/** A size, as a whole number of bytes, at least one, within {@link byteCountBounds}. */
const ByteCount = Schema.Int.check(Schema.isBetween(byteCountBounds)).annotate({
  identifier: "ByteCount",
});

/** The least and the most days an Upload may be kept: a day, and a hundred years. */
const expireAfterBounds = { maximum: 36_500, minimum: 1 } as const;

/**
 * The least and the most pixels `uploads.images.maxEdge` may be. The most is the largest
 * edge a WebP can have.
 */
const maxEdgeBounds = { maximum: 16_383, minimum: 1 } as const;

/** What `uploads.images.maxEdge` starts as, in pixels. */
const defaultMaxEdge = 2560;

/** 100 MiB, in bytes: what `uploads.maxSize` starts as. */
const defaultMaxSize = 100_000_000;

/** The scope Uploads' options are kept under. */
export const uploadsScope = "uploads";

/**
 * Uploads' options, each a key of the scope {@link uploadsScope}. They are one flat Struct,
 * so a Frontend lists them by its fields with no tree to walk.
 */
export const UploadsOptions = Schema.Struct({
  expireAfter: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween(expireAfterBounds)).annotate({
      description: `How many days an upload is kept before it is deleted, from ${expireAfterBounds.minimum} to ${expireAfterBounds.maximum}. When not set, an upload is kept until it is deleted.`,
    })
  ),
  "images.maxEdge": Schema.Int.check(Schema.isBetween(maxEdgeBounds)).annotate({
    default: defaultMaxEdge,
    description: `The longest edge, in pixels, a JPEG, PNG or WebP is made to fit inside when images.process is on, from ${maxEdgeBounds.minimum} to ${maxEdgeBounds.maximum}. A smaller image is never enlarged. The default is ${defaultMaxEdge}.`,
  }),
  "images.process": Schema.Boolean.annotate({
    default: true,
    description:
      "Whether a JPEG, PNG or WebP is re-encoded on upload: made to fit inside images.maxEdge, with its location, camera details and other metadata removed. An animated image is always kept as sent. When off, images are kept as sent, metadata and all. The default is on.",
  }),
  listen: Schema.optionalKey(
    ListenAddress.annotate({
      description:
        "The address the upload server listens on, as host:port, such as 127.0.0.1:7668.",
    })
  ),
  maxSize: ByteCount.annotate({
    default: defaultMaxSize,
    description: "The maximum size of an upload, in bytes. The default is 100 MB.",
  }),
  publicUrl: Schema.optionalKey(
    HttpUrl.annotate({
      description:
        "The address every upload link starts with, an http or https URL, such as https://files.example.com.",
    })
  ),
  "storage.s3.bucket": Schema.optionalKey(
    BucketName.annotate({
      description: "The S3 bucket that stores uploads. It must already exist.",
    })
  ),
  "storage.s3.endpoint": Schema.optionalKey(
    HttpUrl.annotate({
      description:
        "The bucket's S3 endpoint, an http or https URL, such as https://s3.us-east-1.amazonaws.com.",
    })
  ),
  "storage.s3.region": Schema.optionalKey(
    RegionName.annotate({ description: "The bucket's region, such as us-east-1, or auto." })
  ),
  "storage.type": Schema.Literals(["disk", "s3"]).annotate({
    default: "disk",
    description:
      "Where uploads are kept: disk, under the daemon's data directory, or s3, in the bucket the storage.s3 options name and the storage.s3 secrets open. Switching leaves files already uploaded where they are, and their links stop working. The default is disk.",
  }),
});

/** The decoded form of {@link UploadsOptions}. */
export type UploadsOptions = typeof UploadsOptions.Type;

/** The name of one of Uploads' options, such as `storage.s3.bucket`. */
export const UploadsOptionName = Schema.Literals(Struct.keys(UploadsOptions.fields)).annotate({
  description: "One of the options uploads read, such as publicUrl.",
  identifier: "UploadsOptionName",
});

/** The decoded form of {@link UploadsOptionName}. */
export type UploadsOptionName = typeof UploadsOptionName.Type;

/**
 * The Credentials Uploads use, each a name in the scope {@link uploadsScope}: the bucket's
 * keys, which are needed only while `storage.type` is `s3`.
 */
export const uploadsCredentials = {
  "storage.s3.accessKeyId": { description: "The bucket's access key ID." },
  "storage.s3.secretAccessKey": { description: "The bucket's secret access key." },
} as const;

/** The name of one of the Credentials Uploads use. */
export const UploadsCredentialName = Schema.Literals(Struct.keys(uploadsCredentials)).annotate({
  description: "One of the secrets uploads use, such as storage.s3.secretAccessKey.",
  identifier: "UploadsCredentialName",
});

/** The decoded form of {@link UploadsCredentialName}. */
export type UploadsCredentialName = typeof UploadsCredentialName.Type;
