/**
 * The Daemon's read of a link: one question, "read this link", answered with what a page says
 * of itself, the kind of media it is, the first lines of a plain text, or nothing.
 *
 * @packageDocumentation
 */
import { getCACertificates } from "node:tls";

import type { LinkRead } from "@iirc/api";
import { admit, fixedPolicy, parseLink, writeAddress } from "@iirc/link-fetch";
import type { Address, LinkPolicy, Target } from "@iirc/link-fetch";
import { Cache, Context, Duration, Effect, Exit, Layer, Semaphore, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import type { HttpClientRequest } from "effect/http";
import { Dns, NetAddress } from "effect/net";

import { mimeOf, readPage, readText } from "./page.ts";

/** The bounds of every read. */
export const limits = {
  /** How long an answer is kept, here and by a browser. */
  answer: Duration.hours(1),
  /** Links whose answers are kept. */
  kept: 1000,
  /** How long nothing is kept, so a link that failed is read again sooner. */
  nothing: Duration.minutes(5),
  /** The most of a page read, decompressed: its words are in its head. */
  page: 1024 * 1024,
  /** Reads at once. Any more wait their turn. */
  reads: 8,
  /** Redirects followed. The answer at the limit, which is a redirect, is nothing. */
  redirects: 3,
  /** The most of a plain text read, decompressed, for its first lines. */
  text: 16 * 1024,
  /** How long a read may take, from its first request to the last byte it reads. */
  time: Duration.seconds(10),
} as const;

/**
 * How long an answer may be kept, here and by a browser.
 * @param read - The answer.
 * @returns How long.
 */
export const keptFor = (read: LinkRead) =>
  read.kind === "nothing" ? limits.nothing : limits.answer;

/** Reads a link. */
export class LinkReader extends Context.Service<
  LinkReader,
  { readonly read: (link: string) => Effect.Effect<LinkRead> }
>()("@iirc/daemon/LinkReader") {}

/** How the reader is built. Production gives only `version`. */
export interface LinkReaderOptions {
  /** iirc's version, for the user agents. */
  readonly version: string;
  /** What may be read. The fixed policy, which admits public addresses only, unless given. */
  readonly policy?: LinkPolicy;
  /** Certificate authorities to trust as PEM, beside the system's. A test trusts its own. */
  readonly trust?: readonly string[];
}

const nothing: LinkRead = { kind: "nothing" };

const accept = "text/html, application/xhtml+xml;q=0.9, text/plain;q=0.8, */*;q=0.1";

// The one site iirc asks otherwise than as itself. Reddit answers anything but a link-preview
// crawler an 8 KB proof-of-work page titled only "Reddit", and the crawler the post's tags.
// From a hosting provider's address it answers that page to the crawler too, often enough
// that it counts as nothing rather than as a page.
const reddit = {
  blocked: (read: LinkRead) =>
    read.kind === "page" &&
    read.title === "Reddit" &&
    read.description === null &&
    read.site === null &&
    read.image === null,
  is: (hostname: string) => {
    const name = hostname.replace(/\.$/u, "").toLowerCase();

    return name === "reddit.com" || name.endsWith(".reddit.com");
  },
};

/**
 * The system's trust store, or Bun's bundled roots where the system has none.
 * @returns The roots, as PEM.
 */
const systemRoots = () => {
  const system = getCACertificates("system");

  return system.length > 0 ? system : getCACertificates("default");
};

/**
 * The address a link is fetched at: the one that was checked, never its name again.
 * @param target - The link.
 * @param address - The address its name resolved to, checked.
 * @returns The address, as a URL.
 */
const pinned = (target: Target, address: Address) =>
  `${target.scheme}//${writeAddress(address)}:${target.port}${target.path}`;

/**
 * A failure to reach a link, refusing it included, as the client reports one.
 * @param request - The request.
 * @returns The failure, of its cause.
 */
const failed = (request: HttpClientRequest.HttpClientRequest) => (cause: unknown) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({ cause, request }),
  });

/**
 * The base client, under every redirect, so each hop is checked: it parses the link, resolves
 * its name, refuses it if any address is special, and fetches the address it checked with the
 * link's own name as the `Host` and the TLS server name, which Bun verifies the certificate
 * against.
 * @param dns - Resolves a name.
 * @param options - The version, policy, and roots to trust.
 * @returns The client.
 */
const guarded = (dns: Dns.Dns["Service"], options: LinkReaderOptions) => {
  const policy = options.policy ?? fixedPolicy;
  const trust = options.trust ?? [];
  const roots = trust.length === 0 ? {} : { ca: [...systemRoots(), ...trust] };

  // The crawler's agent still names iirc, beside the tokens link-preview crawlers send.
  const agents = {
    crawler: `Mozilla/5.0 (compatible; iirc/${options.version}; +https://github.com/deankerr/iirc) facebookexternalhit/1.1 Twitterbot/1.0`,
    iirc: `iirc/${options.version} (+https://github.com/deankerr/iirc) bot`,
  };

  return HttpClient.make((request, url, signal, fiber) =>
    Effect.gen(function* () {
      const target = yield* Effect.fromResult(parseLink(policy, url.href));

      const addresses =
        target.literal === undefined
          ? (yield* dns.lookup(target.hostname)).map(NetAddress.formatIp)
          : [target.hostname];

      const address = yield* Effect.fromResult(admit(policy, target.port, addresses));
      const fetch = fiber.getRef(FetchHttpClient.Fetch);

      const answer = yield* Effect.tryPromise(
        async () =>
          await fetch(pinned(target, address), {
            headers: {
              ...request.headers,
              host: target.host,
              "user-agent": reddit.is(target.hostname) ? agents.crawler : agents.iirc,
            },
            keepalive: false,
            method: request.method,
            proxy: false,
            redirect: "manual",
            signal,
            // An IP literal is checked against itself.
            ...(target.scheme === "https:" && {
              tls: {
                ...roots,
                ...(target.literal === undefined && {
                  serverName: target.hostname.replace(/\.$/u, ""),
                }),
              },
            }),
          })
      );

      return HttpClientResponse.fromWeb(request, answer);
    }).pipe(Effect.mapError(failed(request)))
  );
};

/**
 * A body's first bytes, at most `cap`; reading stops there.
 * @param body - The body.
 * @param cap - The most read.
 * @returns The bytes.
 */
const firstBytes = <E>(body: Stream.Stream<Uint8Array, E>, cap: number) => {
  let total = 0;

  return body.pipe(
    Stream.takeUntil((chunk) => {
      total += chunk.length;

      return total >= cap;
    }),
    Stream.mkUint8Array,
    Effect.map((bytes) => bytes.subarray(0, cap))
  );
};

const mediaKinds = { audio: "audio", image: "image", video: "video" } as const;

const isMedia = (type: string): type is keyof typeof mediaKinds => Object.hasOwn(mediaKinds, type);

/**
 * Makes the reader: each link read at most once at a time and kept, under the time limit and
 * the cap on reads at once.
 * @param options - The version, and in tests a policy and roots to trust.
 * @returns The reader.
 */
export const makeLinkReader = Effect.fn(function* (options: LinkReaderOptions) {
  const dns = yield* Dns.Dns;

  // Scoped under the redirects, so every hop's connection closes with the read.
  const client = guarded(dns, options).pipe(
    HttpClient.withScope,
    HttpClient.followRedirects(limits.redirects)
  );

  const turns = yield* Semaphore.make(limits.reads);

  const answer = (response: HttpClientResponse.HttpClientResponse) =>
    Effect.gen(function* () {
      const type = mimeOf(response.headers["content-type"] ?? null);

      if (response.status < 200 || response.status > 299 || type === undefined) {
        return nothing;
      }

      const ended = new URL(response.request.url);

      ended.hash = "";

      const link = ended.href;

      // Media is told by its type alone: its body is never read.
      if (isMedia(type.type)) {
        return { kind: "media", link, media: mediaKinds[type.type], type: type.essence } as const;
      }

      if (type.essence === "text/plain") {
        const bytes = yield* firstBytes(response.stream, limits.text);
        const lines = readText(bytes, type);

        return lines === undefined ? nothing : ({ kind: "text", lines, link } as const);
      }

      if (type.essence !== "text/html" && type.essence !== "application/xhtml+xml") {
        return nothing;
      }

      const bytes = yield* firstBytes(response.stream, limits.page);
      const words = yield* Effect.tryPromise(async () => await readPage(bytes, type, link));
      const read: LinkRead = words === undefined ? nothing : { ...words, link };

      return reddit.is(ended.hostname) && reddit.blocked(read) ? nothing : read;
    });

  const read = (link: string): Effect.Effect<LinkRead> =>
    client.get(link, { headers: { accept, "accept-language": "en, *;q=0.5" } }).pipe(
      Effect.flatMap(answer),
      Effect.scoped,
      Effect.timeoutOption(limits.time),
      Effect.map((read) => (read._tag === "Some" ? read.value : nothing)),
      Effect.orElseSucceed(() => nothing),
      turns.withPermits(1)
    );

  const kept = yield* Cache.makeWith(read, {
    capacity: limits.kept,
    timeToLive: (exit: Exit.Exit<LinkRead>) =>
      Exit.isSuccess(exit) ? keptFor(exit.value) : limits.nothing,
  });

  return LinkReader.of({ read: (link) => Cache.get(kept, link) });
});

/**
 * The reader as a Layer, resolving names through `Dns`.
 * @param options - The version, and in tests a policy and roots to trust.
 * @returns The Layer.
 */
export const layerLinkReader = (
  options: LinkReaderOptions
): Layer.Layer<LinkReader, never, Dns.Dns> => Layer.effect(LinkReader)(makeLinkReader(options));
