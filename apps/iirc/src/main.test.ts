import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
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

const indexHtml = "<!doctype html><title>iirc</title><script src=/assets/app-Ab12Cd34.js></script>";
const appJs = "console.log('iirc');";
const secret = "not for the web";

/**
 * A built web frontend: `index.html` and one hashed asset, with a file beside the
 * directory that must never be served, and symbolic links to it and to the asset.
 * @returns The directory.
 */
const webDir = () => {
  const directory = temporary();
  const web = path.join(directory, "web");

  mkdirSync(path.join(web, "assets"), { recursive: true });
  writeFileSync(path.join(web, "index.html"), indexHtml);
  writeFileSync(path.join(web, "assets", "app-Ab12Cd34.js"), appJs);
  writeFileSync(path.join(directory, "secret.txt"), secret);
  // A file and a directory linked from inside to outside, and a file linked to one inside.
  symlinkSync(path.join("..", "secret.txt"), path.join(web, "leak.txt"));
  symlinkSync("..", path.join(web, "outside"));
  symlinkSync(path.join("assets", "app-Ab12Cd34.js"), path.join(web, "linked.js"));

  return web;
};

/**
 * Sends one request exactly as written, with no client resolving its path first.
 * @param base - The Daemon's base URL.
 * @param target - The request target, such as `/../secret.txt`.
 * @returns The whole response, as text.
 */
const raw = async (base: string, target: string) => {
  const { hostname, port } = new URL(base);
  const socket = connect(Number(port), hostname);

  await once(socket, "connect");
  socket.setEncoding("utf-8");
  // Written, not ended: a client that half-closes may have its response dropped. The
  // server closes once it has answered, as `Connection: close` asks.
  socket.write(
    `GET ${target} HTTP/1.1\r\nHost: ${hostname}:${port}\r\nAccept: text/html\r\nConnection: close\r\n\r\n`
  );

  let response = "";

  for await (const chunk of socket) {
    response += String(chunk);
  }

  return response;
};

const navigate = { headers: { accept: "text/html" } };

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
 * Runs `iirc daemon --web` on a fresh data directory, to its end.
 * @param web - The directory to serve.
 * @returns Its exit code, stdout, and stderr.
 */
const daemonWithWeb = async (web: string) =>
  await iirc("daemon", "--data-dir", dataDir(), "--listen", "127.0.0.1:0", `--web=${web}`);

/**
 * Starts `iirc daemon` on an ephemeral port of a host, and waits until it listens.
 * @param host - The host it listens on, such as `0.0.0.0`.
 * @param directory - Its data directory.
 * @param args - More arguments, such as `--web`.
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
 * @param args - More arguments, such as `--web`.
 * @returns Where it listens, its port, and the process.
 */
const startDaemon = async (directory: string, ...args: readonly string[]) =>
  await startDaemonOn("127.0.0.1", directory, ...args);

/**
 * The page's whole policy, with its `frame-src` as given.
 * @param frameSrc - What `frame-src` allows.
 * @returns The `Content-Security-Policy`.
 */
const policy = (frameSrc: string) =>
  `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob: https:; media-src 'self' https:; font-src 'self'; frame-src ${frameSrc}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;

const defaults = [
  "https://www.youtube-nocookie.com",
  "https://player.vimeo.com",
  "https://w.soundcloud.com",
  "https://bandcamp.com",
  "https://open.spotify.com",
  "https://player.twitch.tv",
].join(" ");

/**
 * Sets `ui.previews.players` through the API, as a Frontend would.
 * @param base - The Daemon's base URL.
 * @param key - A key.
 * @param value - The hosts.
 * @returns The response.
 */
const setPlayers = async (base: string, key: string, value: readonly string[]) =>
  await fetch(`${base}/api/ui/previews.players`, {
    body: JSON.stringify({ value }),
    headers: { authorization: `Bearer ${key.trim()}`, "content-type": "application/json" },
    method: "PUT",
  });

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

  describe("daemon --web", () => {
    it("serves the web frontend beside the API, which keeps every path under /api", async () => {
      const directory = dataDir();
      const { stdout: key } = await iirc("key", "create", "phone", "--data-dir", directory);
      const { base, child } = await startDaemon(directory, `--web=${webDir()}`);

      const get = async (target: string, init: RequestInit = navigate) => {
        const response = await fetch(`${base}${target}`, init);

        return {
          body: await response.text(),
          cache: response.headers.get("cache-control"),
          status: response.status,
          type: response.headers.get("content-type"),
        };
      };

      const root = await fetch(base, navigate);
      const page = await get("/");
      const deep = await get("/some/where");
      const asset = await get("/assets/app-Ab12Cd34.js");
      const missingAsset = await get("/assets/gone-Zz99.js");
      const notNavigating = await get("/some/where", {});

      const api = await Promise.all(
        ["/api/nope", "/api", "/api/", "/api/networks/x/nope", "/%61pi/nope"].map(
          async (target) => await get(target)
        )
      );

      const unauthorized = await get("/api/networks");

      const authorized = await get("/api/networks", {
        headers: { authorization: `Bearer ${key.trim()}` },
      });

      const traversals = await Promise.all(
        [
          "/../secret.txt",
          "/..%2fsecret.txt",
          "/%2e%2e/secret.txt",
          "/assets/..%2f..%2fsecret.txt",
          "/assets/%2e%2e/%2e%2e/secret.txt",
        ].map(async (target) => await raw(base, target))
      );

      // Read as a path, each of these is under `/api`, so none may fall back to the page.
      const apiAsWritten = await Promise.all(
        [
          "/assets/../api/nope",
          "//api/nope",
          "///api/x",
          "/./api/x",
          "/%2Fapi/x",
          "/%2fapi/x",
          String.raw`/\api/x`,
          "/%5Capi/x",
          String.raw`/\api\x`,
        ].map(async (target) => await raw(base, target))
      );

      const linked = {
        directory: await raw(base, "/outside/secret.txt"),
        file: await raw(base, "/leak.txt"),
        inside: await get("/linked.js"),
      };

      child.kill("SIGTERM");
      await child.exited;

      expect({
        api,
        apiAsWritten: apiAsWritten.map((response) => ({
          page: response.includes(indexHtml),
          status: response.split(" ")[1],
        })),
        asset,
        authorized: [authorized.status, authorized.body],
        deep,
        headers: {
          csp: root.headers.get("content-security-policy"),
          nosniff: root.headers.get("x-content-type-options"),
          referrer: root.headers.get("referrer-policy"),
        },
        linked: {
          directory: [linked.directory.split(" ")[1], linked.directory.includes(secret)],
          file: [linked.file.split(" ")[1], linked.file.includes(secret)],
          inside: linked.inside,
        },
        missingAsset: [missingAsset.status, missingAsset.cache],
        notNavigating: notNavigating.status,
        page,
        traversals: traversals.map((response) => ({
          leaked: response.includes(secret),
          status: response.split(" ")[1],
        })),
        unauthorized: [unauthorized.status, unauthorized.body],
      }).toStrictEqual({
        api: Array.from({ length: 5 }, () => ({ body: "", cache: null, status: 404, type: null })),
        apiAsWritten: Array.from({ length: 9 }, () => ({ page: false, status: "404" })),
        asset: {
          body: appJs,
          cache: "public, max-age=31536000, immutable",
          status: 200,
          type: "text/javascript; charset=utf-8",
        },
        authorized: [200, "[]"],
        deep: { body: indexHtml, cache: "no-cache", status: 200, type: "text/html; charset=utf-8" },
        headers: {
          csp: "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob: https:; media-src 'self' https:; font-src 'self'; frame-src https://www.youtube-nocookie.com https://player.vimeo.com https://w.soundcloud.com https://bandcamp.com https://open.spotify.com https://player.twitch.tv; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
          nosniff: "nosniff",
          referrer: "no-referrer",
        },
        // A link out of the directory is refused, whether to a file or through a
        // directory. One that stays inside is served: what matters is where the bytes are.
        linked: {
          directory: ["404", false],
          file: ["404", false],
          inside: {
            body: appJs,
            cache: "no-cache",
            status: 200,
            type: "text/javascript; charset=utf-8",
          },
        },
        missingAsset: [404, null],
        notNavigating: 404,
        page: { body: indexHtml, cache: "no-cache", status: 200, type: "text/html; charset=utf-8" },
        traversals: Array.from({ length: 5 }, () => ({ leaked: false, status: "404" })),
        unauthorized: [401, '{"_tag":"Unauthorized"}'],
      });
    });

    it("lets a Preview's image and video load from any https host, and neither over http", async () => {
      const directory = dataDir();
      const { base, child } = await startDaemon(directory, `--web=${webDir()}`);
      const response = await fetch(base, navigate);
      const served = response.headers.get("content-security-policy") ?? "";

      child.kill("SIGTERM");
      await child.exited;

      // The sources a directive lists, or `default-src`'s where it lists none, as a browser
      // falls back to it.
      const directives = new Map(
        served.split("; ").map((directive) => {
          const [name = "", ...sources] = directive.split(" ");

          return [name, sources] as const;
        })
      );

      const loads = (directive: string, link: string) => {
        const sources = directives.get(directive) ?? directives.get("default-src") ?? [];
        const { origin, protocol } = new URL(link);

        return sources.includes(protocol) || (sources.includes("'self'") && origin === base);
      };

      expect({
        httpImage: loads("img-src", "http://cdn.example.org/cat.png"),
        httpVideo: loads("media-src", "http://cdn.example.org/clip.mp4"),
        httpsImage: loads("img-src", "https://cdn.example.org/cat.png"),
        httpsVideo: loads("media-src", "https://cdn.example.org/clip.mp4"),
      }).toStrictEqual({ httpImage: false, httpVideo: false, httpsImage: true, httpsVideo: true });
    });

    describe("frame-src", () => {
      it("follows the Owner's list on the next load, with no restart, and none when it is empty", async () => {
        const directory = dataDir();
        const { stdout: key } = await iirc("key", "create", "phone", "--data-dir", directory);
        const { base, child } = await startDaemon(directory, `--web=${webDir()}`);

        const csp = async (target = "/") => {
          const response = await fetch(`${base}${target}`, navigate);

          return response.headers.get("content-security-policy");
        };

        const before = await csp();
        const custom = await setPlayers(base, key, ["media.example.org", "a.b.example.net"]);
        const afterCustom = await csp();
        const afterCustomAsset = await csp("/assets/app-Ab12Cd34.js");
        const empty = await setPlayers(base, key, []);
        const afterEmpty = await csp();
        const afterEmptyDeep = await csp("/some/where");

        child.kill("SIGTERM");
        await child.exited;

        expect({
          afterCustom,
          afterCustomAsset,
          afterEmpty,
          afterEmptyDeep,
          before,
          statuses: [custom.status, empty.status],
        }).toStrictEqual({
          afterCustom: policy("https://media.example.org https://a.b.example.net"),
          afterCustomAsset: policy("https://media.example.org https://a.b.example.net"),
          afterEmpty: policy("'none'"),
          afterEmptyDeep: policy("'none'"),
          before: policy(defaults),
          statuses: [200, 200],
        });
      });
    });

    it("refuses to start without a directory holding index.html, in one line", async () => {
      const missing = path.join(temporary(), "nowhere");
      const empty = temporary();

      const noDirectory = await daemonWithWeb(missing);
      const noIndex = await daemonWithWeb(empty);

      expect({
        noDirectory: [noDirectory.code, noDirectory.stderr],
        noIndex: [noIndex.code, noIndex.stderr],
      }).toStrictEqual({
        noDirectory: [1, `The web app in ${missing} could not be served: it has no index.html.\n`],
        noIndex: [1, `The web app in ${empty} could not be served: it has no index.html.\n`],
      });
    });

    it("refuses a bare --web in one line when run from source, with nothing built in", async () => {
      const dataDir = path.join(temporary(), "data");

      const refused = await iirc(
        "daemon",
        "--data-dir",
        dataDir,
        "--listen",
        "127.0.0.1:0",
        "--web"
      );

      expect({ ...refused, made: existsSync(dataDir) }).toStrictEqual({
        code: 1,
        made: false,
        stderr:
          "This build of iirc has no built-in web app, so --web needs a directory, such as --web=apps/web/dist.\n",
        stdout: "",
      });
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
