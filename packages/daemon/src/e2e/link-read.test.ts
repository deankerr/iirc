import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as Https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";

import { loopbackPolicy } from "@iirc/link-fetch/testing";
import { Effect, Schema } from "effect";
import { Dns } from "effect/net";
import { describe, expect, it } from "vitest";

import { makeLinkReader } from "../links/reader.ts";

/**
 * Makes a self-signed certificate for one name with `openssl`, valid for a day.
 * @param name - The name.
 * @returns Its key and certificate, as PEM.
 */
const certificate = (name: string) => {
  const directory = mkdtempSync(path.join(tmpdir(), "iirc-link-read-"));

  try {
    const key = path.join(directory, "key.pem");
    const cert = path.join(directory, "cert.pem");

    const made = Bun.spawnSync([
      "openssl",
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-days",
      "1",
      "-subj",
      `/CN=${name}`,
      "-addext",
      `subjectAltName=DNS:${name}`,
      "-keyout",
      key,
      "-out",
      cert,
    ]);

    if (made.exitCode !== 0) {
      throw new Error(`openssl failed: ${made.stderr.toString()}`);
    }

    return { cert: readFileSync(cert, "utf-8"), key: readFileSync(key, "utf-8") };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

/** What a request reached the site with. */
interface Seen {
  readonly host: string | undefined;
  readonly servername: string | undefined;
  readonly local: string | undefined;
}

// A TLS socket says what SNI the client sent. Bun's is not a `TLSSocket`, so it is read by shape.
const isNamed = Schema.is(Schema.Struct({ servername: Schema.String }));
const Listening = Schema.Struct({ port: Schema.Int });

/**
 * An HTTPS site on loopback for one name, which records each request, closed with the Scope.
 * @param pem - Its certificate.
 * @returns Its port, and what it has seen.
 */
const site = (pem: { readonly cert: string; readonly key: string }) =>
  Effect.acquireRelease(
    Effect.callback<{ server: Https.Server; port: number; seen: Seen[] }>((resume) => {
      const seen: Seen[] = [];

      const server = Https.createServer(pem, (request, response) => {
        const { socket } = request;

        seen.push({
          host: request.headers.host,
          local: socket.localAddress,
          servername: isNamed(socket) ? socket.servername : undefined,
        });
        response.writeHead(200, { "content-type": "text/html" });
        response.end(`<meta property="og:title" content="Checked">`);
      });

      server.on("tlsClientError", () => null);
      server.listen(0, "127.0.0.1", () => {
        const { port } = Schema.decodeUnknownSync(Listening)(server.address());

        resume(Effect.succeed({ port, seen, server }));
      });
    }),
    ({ server }) =>
      Effect.callback<Https.Server>((resume) => {
        server.closeAllConnections();
        server.close(() => {
          resume(Effect.succeed(server));
        });
      })
  );

describe("a read over a real socket", () => {
  it("connects to the address it checked, under the link's own name, and verifies it", async () => {
    const pem = certificate("iirc.test");

    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { port, seen } = yield* site(pem);

          const reader = yield* makeLinkReader({
            policy: loopbackPolicy(port),
            trust: [pem.cert],
            version: "1.2.3",
          }).pipe(
            Effect.provide(
              Dns.layerStatic({
                hosts: { "iirc.test": ["127.0.0.1"], "other.test": ["127.0.0.1"] },
              })
            )
          );

          const named = yield* reader.read(`https://iirc.test:${port}/`);
          // The same address under a name the certificate is not for.
          const misnamed = yield* reader.read(`https://other.test:${port}/`);

          return { misnamed, named, port, seen };
        })
      )
    );

    expect(result.named).toMatchObject({ kind: "page", title: "Checked" });
    expect(result.misnamed).toStrictEqual({ kind: "nothing" });
    expect(result.seen).toStrictEqual([
      {
        host: `iirc.test:${result.port}`,
        local: "127.0.0.1",
        servername: "iirc.test",
      },
    ]);
  });
});
