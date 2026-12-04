import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { run, startDaemon } from "./daemon.ts";

const app = path.join(import.meta.dirname, "..", "..");
const unit = path.join(app, "systemd", "iirc.service");
const analyze = Bun.which("systemd-analyze");

/**
 * A loopback port that takes one Connection and keeps every Line it is sent, and answers
 * nothing, which is as far as an Ircd need go for a Daemon to begin registering.
 * @returns Its port, a wait for the first `NICK`, the Lines once the far end hangs up, and a
 * way to stop listening.
 */
const listenAsIrcd = () => {
  const lines: string[] = [];
  const decoder = new TextDecoder();
  const named = Promise.withResolvers<undefined>();
  const closed = Promise.withResolvers<readonly string[]>();
  let buffered = "";

  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      close: () => {
        closed.resolve(lines);
      },
      data: (_, chunk) => {
        buffered += decoder.decode(chunk, { stream: true });
        const parts = buffered.split("\r\n");
        buffered = parts.pop() ?? "";
        lines.push(...parts);

        if (lines.some((line) => line.split(" ", 1)[0] === "NICK")) {
          named.resolve(undefined);
        }
      },
    },
  });

  return {
    closed: closed.promise,
    named: named.promise,
    port: server.port,
    stop: () => {
      server.stop(true);
    },
  };
};

/**
 * Compiles `iirc` with `build.ts`, as `bun run build:iirc` does.
 * @param outfile - Where the executable goes.
 */
const build = async (outfile: string) => {
  const built = await run(["bun", path.join(app, "build.ts")], "--outfile", outfile);

  if (built.code !== 0) {
    throw new Error(`iirc did not compile: ${built.stderr}`);
  }
};

describe("the compiled iirc", () => {
  let directory: string;
  let iirc: string;

  beforeAll(async () => {
    directory = mkdtempSync(path.join(tmpdir(), "iirc-binary-e2e-"));
    iirc = path.join(directory, "iirc");
    await build(iirc);
  }, 120_000);

  afterAll(() => {
    rmSync(directory, { force: true, recursive: true });
  });

  it(
    "says QUIT and hangs up on its Networks when SIGTERM stops it",
    { timeout: 60_000 },
    async () => {
      const dataDir = path.join(directory, "quitting-data");
      const created = await run([iirc], "key", "create", "quitter", "--data-dir", dataDir);
      const key = created.stdout.trim();
      const ircd = listenAsIrcd();
      const { base, child } = await startDaemon([iirc], dataDir);

      try {
        const configured = await fetch(`${base}/api/networks/private`, {
          body: JSON.stringify({
            channels: [],
            declined: [],
            enabled: true,
            fallbackEncoding: "windows-1252",
            login: { _tag: "None" },
            nicks: ["iirc"],
            realname: "iirc",
            servers: [{ host: "127.0.0.1", port: ircd.port, tls: false }],
            username: "iirc",
          }),
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          method: "PUT",
        });

        // Registering has begun once the Daemon has said who it is.
        await ircd.named;
        child.kill("SIGTERM");

        const [exited, lines] = await Promise.all([child.exited, ircd.closed]);

        expect({
          configured: configured.status,
          exited,
          quit: lines.some((line) => line.split(" ", 1)[0] === "QUIT"),
        }).toStrictEqual({ configured: 200, exited: 0, quit: true });
      } finally {
        child.kill("SIGTERM");
        await child.exited;
        ircd.stop();
      }
    }
  );

  it(
    "stops while a Frontend follows a stream, ending the stream and logging no error",
    { timeout: 60_000 },
    async () => {
      const dataDir = path.join(directory, "followed-data");
      const created = await run([iirc], "key", "create", "follower", "--data-dir", dataDir);
      const key = created.stdout.trim();
      const { base, child } = await startDaemon([iirc], dataDir);

      try {
        const following = await fetch(`${base}/api/options/changes`, {
          headers: { authorization: `Bearer ${key}` },
        });

        const reader = following.body?.getReader();

        // The options in force come first, so one read says the stream is open.
        await reader?.read();
        child.kill("SIGTERM");

        const ended = (async () => {
          try {
            for (;;) {
              // oxlint-disable-next-line no-await-in-loop -- reading a stream in order
              const chunk = await reader?.read();

              if (chunk === undefined || chunk.done) {
                return chunk !== undefined;
              }
            }
          } catch {
            return false;
          }
        })();

        // What it logs from here to its end. Starting it read part of the log already, so
        // the rest is read as that was, by a reader.
        const rest = (async () => {
          const log = child.stderr.getReader();
          const decoder = new TextDecoder();
          let text = "";

          for (;;) {
            // oxlint-disable-next-line no-await-in-loop -- reading the log in order
            const chunk = await log.read();

            if (chunk.done) {
              return text;
            }

            text += decoder.decode(chunk.value, { stream: true });
          }
        })();

        const [exited, logged] = await Promise.all([child.exited, rest]);

        // Every line it logs is a log line: an error a stream was cut with is not one.
        const unlogged = logged
          .split("\n")
          .filter((line) => line !== "" && !line.startsWith("timestamp="));

        expect({ ended: await ended, exited, unlogged }).toStrictEqual({
          ended: true,
          exited: 0,
          unlogged: [],
        });
      } finally {
        child.kill("SIGTERM");
        await child.exited;
      }
    }
  );

  it(
    "keeps an uploaded file on disk, its link opens on the upload server and nothing else does, through a rename and until it is deleted",
    { timeout: 60_000 },
    async () => {
      const dataDir = path.join(directory, "uploading-data");
      const created = await run([iirc], "key", "create", "uploader", "--data-dir", dataDir);
      const key = created.stdout.trim();
      const authorization = { authorization: `Bearer ${key}` };

      // A port the kernel picks, free once the probe lets it go.
      const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: () => {} } });
      const listener = `http://127.0.0.1:${probe.port}`;

      probe.stop(true);

      const { base, child } = await startDaemon([iirc], dataDir);

      try {
        const set = async (option: string, value: string | number) => {
          const response = await fetch(`${base}/api/options/${option}`, {
            body: JSON.stringify({ value }),
            headers: { ...authorization, "content-type": "application/json" },
            method: "PUT",
          });

          return response.status;
        };

        const options = await Promise.all([
          set("uploads.listen", new URL(listener).host),
          set("uploads.publicUrl", listener),
          set("uploads.maxSize", 200_000_000),
          set("uploads.expireAfter", 1),
        ]);

        const bytes = new TextEncoder().encode("hello from iirc, kept on disk");

        const uploaded = await fetch(
          `${base}/api/uploads?name=${encodeURIComponent("my notes.txt")}`,
          { body: bytes, headers: authorization, method: "POST" }
        );

        const upload = Schema.decodeUnknownSync(
          Schema.Struct({
            expiresAt: Schema.Finite,
            id: Schema.String,
            link: Schema.String,
            uploadedAt: Schema.Finite,
          })
        )(await uploaded.json());

        // The link listener binds once the options reach it, so it is asked until it answers.
        const opened = await vi.waitFor(
          async () => {
            const response = await fetch(upload.link);

            if (response.status !== 200) {
              throw new Error(`the link answered ${response.status}`);
            }

            return response;
          },
          { interval: 50, timeout: 20_000 }
        );

        const ranged = await fetch(upload.link, { headers: { range: "bytes=6-9" } });

        // Past the 128 MiB Bun refuses a body by default, though under `uploads.maxSize`.
        const large = await fetch(`${base}/api/uploads`, {
          body: new Uint8Array(130 * 1024 * 1024),
          headers: authorization,
          method: "POST",
        });

        const largeUpload = large.ok
          ? Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String, size: Schema.Finite }))(
              await large.json()
            )
          : undefined;

        const largeSize = largeUpload?.size;
        const largeId = largeUpload?.id;

        const elsewhere = await fetch(`${listener}/api/health`);

        // The storage read puts, reads and deletes a probe in the directory the files are in.
        const storageRead = await fetch(`${base}/api/uploads/storage`, { headers: authorization });
        const storage: unknown = await storageRead.json();
        const stored = new Set(readdirSync(path.join(dataDir, "uploads")));
        const onDisk = new Uint8Array(readFileSync(path.join(dataDir, "uploads", upload.id)));

        const renamed = await fetch(`${base}/api/uploads/${upload.id}`, {
          body: JSON.stringify({ name: "renamed.txt" }),
          headers: { ...authorization, "content-type": "application/json" },
          method: "PATCH",
        });

        const oldLink = await fetch(upload.link);

        const deleted = await fetch(`${base}/api/uploads/${upload.id}`, {
          headers: authorization,
          method: "DELETE",
        });

        const goneLink = await fetch(upload.link);

        expect({
          afterDelete: goneLink.status,
          afterRename: oldLink.status,
          body: new Uint8Array(await opened.arrayBuffer()),
          csp: opened.headers.get("content-security-policy"),
          deleted: deleted.status,
          elsewhere: elsewhere.status,
          expiresIn: upload.expiresAt - upload.uploadedAt,
          large: { size: largeSize, status: large.status },
          leftOnDisk: existsSync(path.join(dataDir, "uploads", upload.id)),
          link: upload.link,
          nosniff: opened.headers.get("x-content-type-options"),
          onDisk,
          options,
          range: { body: await ranged.text(), status: ranged.status },
          renamed: renamed.status,
          storage,
          stored,
          uploaded: uploaded.status,
        }).toStrictEqual({
          afterDelete: 404,
          afterRename: 200,
          body: bytes,
          csp: "sandbox allow-downloads; default-src 'none'",
          deleted: 204,
          elsewhere: 404,
          expiresIn: 86_400_000,
          large: { size: 130 * 1024 * 1024, status: 200 },
          leftOnDisk: false,
          link: `${listener}/${upload.id}/my-notes.txt`,
          nosniff: "nosniff",
          onDisk: bytes,
          options: [200, 200, 200, 200],
          range: { body: "from", status: 206 },
          renamed: 200,
          storage: {
            probe: { _tag: "Reachable" },
            store: "disk",
            totalBytes: bytes.length + 130 * 1024 * 1024,
            uploadCount: 2,
          },
          stored: new Set([upload.id, largeId]),
          uploaded: 200,
        });
      } finally {
        child.kill("SIGTERM");
        await child.exited;
      }
    }
  );

  it.skipIf(analyze === null)("has a user unit that systemd reads without complaint", async () => {
    // The unit runs `~/.local/bin/iirc`, which this run does not install, so a copy names the
    // executable just built, and is checked as it stands otherwise.
    const copy = path.join(directory, "iirc.service");

    writeFileSync(copy, readFileSync(unit, "utf-8").replaceAll("%h/.local/bin/iirc", iirc));

    await expect(
      run([analyze ?? "systemd-analyze"], "verify", "--user", copy)
    ).resolves.toStrictEqual({
      code: 0,
      stderr: "",
      stdout: "",
    });
  });
});
