import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const main = path.join(import.meta.dirname, "main.ts");

const directories: string[] = [];

const temporary = () => {
  const directory = mkdtempSync(path.join(tmpdir(), "iirc-app-"));

  directories.push(directory);

  return directory;
};

const dataDir = () => path.join(temporary(), "data");

/**
 * Runs `iirc` to its end, with more in its environment.
 * @param env - What to add to the environment.
 * @param args - Its arguments.
 * @returns Its exit code, stdout, and stderr.
 */
const iircWith = async (env: Readonly<Record<string, string>>, ...args: readonly string[]) => {
  const child = Bun.spawn(["bun", main, ...args], {
    env: { ...process.env, ...env },
    stderr: "pipe",
    stdout: "pipe",
  });

  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);

  return { code, stderr, stdout };
};

/**
 * Runs `iirc` to its end.
 * @param args - Its arguments.
 * @returns Its exit code, stdout, and stderr.
 */
const iirc = async (...args: readonly string[]) => await iircWith({}, ...args);

/**
 * Starts `iirc daemon` on an ephemeral port of a host, and waits until it listens.
 * @param host - The host it listens on, such as `0.0.0.0`.
 * @param directory - Its data directory.
 * @param args - More arguments.
 * @returns Where it listens on loopback, its port, and the process.
 */
const startDaemonOn = async (host: string, directory: string, ...args: readonly string[]) => {
  const child = Bun.spawn(
    ["bun", main, "daemon", "--data-dir", directory, "--listen", `${host}:0`, ...args],
    {
      stderr: "pipe",
      stdout: "pipe",
    }
  );

  const reader = child.stderr.getReader();
  const decoder = new TextDecoder();
  let logged = "";

  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- reading the log in order
    const chunk = await reader.read();

    if (chunk.done) {
      throw new Error(`the daemon ended before listening: ${logged}`);
    }

    logged += decoder.decode(chunk.value);
    const port = /Listening on http:\/\/[^\s]+:(?<port>\d+)/u.exec(logged)?.groups?.port;

    if (port !== undefined) {
      reader.releaseLock();

      return { base: `http://127.0.0.1:${port}`, child, port };
    }
  }
};

/**
 * Starts `iirc daemon` on an ephemeral port, and waits until it listens.
 * @param directory - Its data directory.
 * @param args - More arguments.
 * @returns Where it listens, its port, and the process.
 */
const startDaemon = async (directory: string, ...args: readonly string[]) =>
  await startDaemonOn("127.0.0.1", directory, ...args);

/**
 * Listens on loopback until stopped, answering each connection as told, or never.
 * @param answer - What to do with a connection, if anything.
 * @returns The listener.
 */
const listening = (answer?: (socket: Bun.Socket) => void) =>
  Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data: () => {
        // Whatever is asked, it answers only as `answer` did when it opened.
      },
      open: (socket) => answer?.(socket),
    },
  });

describe("iirc", () => {
  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  describe("key create", () => {
    it("prints the key once on stdout, and refuses a name taken", async () => {
      const directory = dataDir();
      const first = await iirc("key", "create", "phone", "--data-dir", directory);
      const again = await iirc("key", "create", "phone", "--data-dir", directory);

      expect({
        again: [again.code, again.stdout, again.stderr.trim()],
        first: [first.code, /^iirc_[\w-]{43}\n$/u.test(first.stdout), first.stderr],
      }).toStrictEqual({
        again: [1, "", "A key named phone already exists. Choose another name."],
        first: [0, true, ""],
      });
    });
  });

  describe("daemon", () => {
    it("serves the API to its keys, holds its data directory, and exits 0 on SIGTERM", async () => {
      const directory = dataDir();
      const { stdout: key } = await iirc("key", "create", "phone", "--data-dir", directory);
      const { base, child } = await startDaemon(directory);

      const withKey = await fetch(`${base}/api/networks`, {
        headers: { authorization: `Bearer ${key.trim()}` },
      });

      const withoutKey = await fetch(`${base}/api/networks`);
      const second = await iirc("daemon", "--data-dir", directory, "--listen", "127.0.0.1:0");
      const keyWhileRunning = await iirc("key", "create", "agent", "--data-dir", directory);

      child.kill("SIGTERM");

      expect({
        exited: await child.exited,
        keyWhileRunning: keyWhileRunning.code,
        second: [second.code, second.stderr.includes("in use by another process")],
        statuses: [withKey.status, await withKey.text(), withoutKey.status],
      }).toStrictEqual({
        exited: 0,
        keyWhileRunning: 1,
        second: [1, true],
        statuses: [200, "[]", 401],
      });
    });

    it("refuses a listen address it cannot read", async () => {
      const result = await iirc("daemon", "--data-dir", dataDir(), "--listen", "localhost");

      expect(result.code).not.toBe(0);
    });
  });

  describe("health", () => {
    it("exits 0 for a Daemon that answers well, on loopback and on a wildcard", async () => {
      const onLoopback = await startDaemon(dataDir());
      const onWildcard = await startDaemonOn("0.0.0.0", dataDir());
      const loopback = await iirc("health", "--listen", `127.0.0.1:${onLoopback.port}`);
      const wildcard = await iirc("health", "--listen", `0.0.0.0:${onWildcard.port}`);

      onLoopback.child.kill("SIGTERM");
      onWildcard.child.kill("SIGTERM");
      await Promise.all([onLoopback.child.exited, onWildcard.child.exited]);

      expect({ loopback, wildcard }).toStrictEqual({
        loopback: { code: 0, stderr: "", stdout: "" },
        wildcard: { code: 0, stderr: "", stdout: "" },
      });
    });

    it("exits 1 with one line for a Daemon that answers unwell, naming the part", async () => {
      const unwell = listening((socket) => {
        const body = '{"_tag":"Unwell","part":"projector"}';

        socket.end(
          `HTTP/1.1 503 Service Unavailable\r\ncontent-type: application/json\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`
        );
      });

      const result = await iirc("health", "--listen", `127.0.0.1:${unwell.port}`);

      unwell.stop(true);

      expect(result).toStrictEqual({
        code: 1,
        stderr: `The daemon at 127.0.0.1:${unwell.port} is unhealthy: its projector has stopped until it restarts.\n`,
        stdout: "",
      });
    });

    it("asks the Daemon itself, past a proxy in the environment and never following a redirect", async () => {
      const daemon = await startDaemon(dataDir());

      // Anything that answers, but is not the Daemon at the address asked.
      const proxy = listening((socket) => {
        socket.end("HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
      });

      const redirecting = listening((socket) => {
        socket.end(
          `HTTP/1.1 302 Found\r\nlocation: http://127.0.0.1:${daemon.port}/api/health\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`
        );
      });

      const proxied = await iircWith(
        {
          // No exemption for loopback, which would pass without the fix.
          HTTP_PROXY: `http://127.0.0.1:${proxy.port}`,
          NO_PROXY: "",
          http_proxy: `http://127.0.0.1:${proxy.port}`,
          no_proxy: "",
        },
        "health",
        "--listen",
        `127.0.0.1:${daemon.port}`
      );

      const redirected = await iirc("health", "--listen", `127.0.0.1:${redirecting.port}`);

      proxy.stop(true);
      redirecting.stop(true);
      daemon.child.kill("SIGTERM");
      await daemon.child.exited;

      expect({ proxied, redirected }).toStrictEqual({
        proxied: { code: 0, stderr: "", stdout: "" },
        redirected: {
          code: 1,
          stderr: `Something at 127.0.0.1:${redirecting.port} responded, but it is not an iirc daemon.\n`,
          stdout: "",
        },
      });
    });

    it("exits 1 with one line when nothing answers, listening or not", async () => {
      const closed = listening();

      closed.stop(true);

      // Accepts a connection, and never answers on it.
      const silent = listening();
      const refused = await iirc("health", "--listen", `127.0.0.1:${closed.port}`);
      const unanswered = await iirc("health", "--listen", `127.0.0.1:${silent.port}`);

      silent.stop(true);

      expect({ refused, unanswered }).toStrictEqual({
        refused: {
          code: 1,
          stderr: `No response from 127.0.0.1:${closed.port}.\n`,
          stdout: "",
        },
        unanswered: {
          code: 1,
          stderr: `No response from 127.0.0.1:${silent.port} within 5s.\n`,
          stdout: "",
        },
      });
    });
  });
});
