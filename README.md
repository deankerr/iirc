# iirc

iirc is an always-on IRC client you can build on. A headless Daemon stays on your IRC Networks, records every Line in an append-only Journal, and exposes everything through a typed HTTP API, so a browser, a script, or an agent can drive it. It is built from a modular library, a pure protocol core with Effect runtime pieces on top, that other projects can use alone. Bun, TypeScript, and Effect. MIT licensed.

## What works today

- **The Daemon** stays on any number of Networks, redials with backoff, rejoins Channels, and answers the keepalive. It paces what it sends, and stops gracefully with a `QUIT`. It logs in to a service where there is no SASL, sends `OPER` with a Credential as each Session begins, takes a configured nick back once its holder leaves it, and answers CTCP `VERSION`, `PING`, `TIME`, and `CLIENTINFO` within a budget.
- **The RFC floor,** on any Ircd that speaks RFC 1459 and 2812, with or without cap negotiation.
- **IRCv3,** as Features the Client turns on while an Ircd offers them. `packages/client/src/features` holds one file for each.
- **The Journal** in SQLite. A restart rebuilds every Network from it, and News resumes from any point in it.
- **The API:** configure and remove Networks, say things, hold Credentials, read what the Client knows and its machines' states, run Lookups, follow News as Server-Sent Events, read and close Timelines, and have the Daemon read a link for a page's words and image, refusing any link that leads into a private network.
- **Uploads,** on once `uploads.publicUrl` is set: a file sent as the raw body of one request is kept under the data directory, or in an S3-compatible bucket, and served at its link by a listener of its own, which answers nothing else. A still JPEG, PNG or WebP is re-encoded to fit inside `uploads.images.maxEdge`, which removes its location, camera details and other metadata, and gets a thumbnail; a HEIC is refused. Everything else, including an animated image, a video or a document, is kept as sent, metadata and all. `uploads.images.process` turns re-encoding off.
- **Logs and traces:** the Daemon keeps its latest log lines, each with its fields and the span it was logged inside and how long that had run, for any Frontend to read and follow, and while `telemetry.otlp.endpoint` is set it sends its traces to that OpenTelemetry collector over OTLP/HTTP.
- **The web frontend,** served by `iirc daemon --web` on the API's own origin: Timelines in split Panes, a Composer with commands, completion, and uploading, a keymap, search, Lookups, a Channel's members, the list of Uploads, notifications, options, and themes, on a desktop or a phone.
- **Previews** are worked out in the browser from each link, and their images, video and sound load straight from the link's host. When a Preview loads, each site your browser asks for it, such as the link's host, the host of its image or video, or the site a rule reads it from, sees your browser's address, so Previews are off until you turn them on with `ui.previews`, for every device or as one device's own choice, or with `/previews` in one conversation.

## Quick start

Needs Bun 1.4.5.

```sh
bun install
bun run check         # lint and format (Ultracite)
bun run knip          # unused files and dependencies
bun run test          # every workspace's tests, with no network
bun run e2e           # the end-to-end suites
bun run build:web     # the web frontend, into apps/web/dist
bun run build:iirc    # one executable, dist/iirc, with the web frontend inside
```

`bun run e2e` needs Playwright's Chromium, which `bunx playwright install chromium` fetches.

## Run a Daemon

```sh
KEY=$(bun run iirc key create demo --data-dir ~/.local/share/iirc)   # prints the key once
bun run iirc daemon --data-dir ~/.local/share/iirc                    # serves on 127.0.0.1:7667
```

To use the web frontend, build it and serve it with the Daemon, then open `http://127.0.0.1:7667` and sign in with the key:

```sh
bun run build:web
bun run iirc daemon --data-dir ~/.local/share/iirc --web=apps/web/dist
```

Then, from another shell, add a Network and watch it:

```sh
API=http://127.0.0.1:7667/api
AUTH="Authorization: Bearer $KEY"

curl -X PUT "$API/networks/libera" -H "$AUTH" -H 'content-type: application/json' -d '{
  "enabled": true,
  "servers": [{ "host": "irc.libera.chat", "port": 6697, "tls": true }],
  "nicks": ["my-nick"], "username": "iirc", "realname": "iirc",
  "login": { "_tag": "None" },
  "channels": [{ "name": "#my-channel" }],
  "declined": [], "fallbackEncoding": "windows-1252", "answerCtcp": true,
  "whoOnJoin": true
}'

curl -N "$API/news" -H "$AUTH"                         # News as Server-Sent Events
curl "$API/networks/libera/known" -H "$AUTH"           # Session, Self, Channels, members
curl "$API/networks/libera/inspect" -H "$AUTH"         # machine states, caps, timers, queues
curl -X POST "$API/networks/libera/say" -H "$AUTH" -H 'content-type: application/json' \
  -d '{ "kind": "Privmsg", "target": "#my-channel", "text": "hello from iirc" }'
```

Configuration always goes whole, so joining or parting a Channel is another `PUT`. `packages/api/src/api.ts` declares every route.

## Run it as a service

`bun run build:iirc` makes one executable, `dist/iirc`, with the web frontend inside. `iirc key create` holds the data directory, so it refuses while the Daemon runs: create a key before the first start, or stop the service first. The first key also makes the data directory, which the service needs before it starts.

As a systemd user service:

```sh
bun run build:iirc
install -D -m 0755 dist/iirc ~/.local/bin/iirc
install -D -m 0644 apps/iirc/systemd/iirc.service ~/.config/systemd/user/iirc.service
~/.local/bin/iirc key create browser --data-dir ~/.local/share/iirc   # prints the key, once
systemctl --user daemon-reload
systemctl --user enable --now iirc
```

Then open `http://127.0.0.1:7667`, sign in with the key, and add a Network from the Composer, such as `/network add libera irc.libera.chat my-nick`. `journalctl --user -u iirc` shows the log. A user service runs only while its user has a session, so run `loginctl enable-linger` once for one that starts at boot and stays on after you log out. To upgrade, build again, copy the executable over the old one, and `systemctl --user restart iirc`.

With Docker Compose, which needs nothing but Docker:

```sh
docker compose build
docker compose run --rm iirc key create browser --data-dir /var/lib/iirc   # prints the key, once
docker compose up -d
```

`docker compose logs -f iirc` shows the log. To upgrade, pull the checkout, then `docker compose build` and `docker compose up -d`, which recreates the container on the same data. `compose.yaml` publishes the API on the machine's loopback alone, which needs Docker Engine 28 or later, the first that keeps other machines on the network from reaching such a port. No image is published.

The web frontend installs as an app from the browser. Installing needs a secure context, so a Daemon reached other than on `localhost` needs TLS in front of it. An app installed on iOS holds a Sign-in of its own, apart from Safari's.

## Keep uploads in a bucket

Uploads are kept under the data directory unless you choose a bucket. Any S3-compatible service works, such as AWS S3, Cloudflare R2, Backblaze B2 or MinIO. The Daemon makes nothing in it, so create the bucket first, and keep it private: links are answered by the Daemon's upload server, never by the bucket. Give the Daemon a key that can read, write and delete objects in that bucket alone, list it, and abort a multipart upload. On AWS that is `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`, `s3:ListBucket` and `s3:AbortMultipartUpload`: without `s3:ListBucket`, AWS answers a missing file as access denied, so its link says storage is unavailable rather than not found.

Set `storage.type` to `s3`, then the bucket's options, such as from the Composer:

```
/set storage.type s3
/set storage.s3.endpoint https://<account>.r2.cloudflarestorage.com
/set storage.s3.bucket iirc-uploads
/set storage.s3.region auto
/set storage.s3.accessKeyId
/set storage.s3.secretAccessKey
```

The two keys are secrets: `/set` with the option alone asks for each in a password prompt. Until every one of them and `uploads.publicUrl` are set, uploads are off, and the uploads view names what is missing.

A Daemon stopped part way through a large upload can leave the parts it had sent in the bucket, where they take space but are no file. A lifecycle rule that aborts incomplete multipart uploads after a day clears them.

Switching `storage.type` leaves the files already uploaded where they are, under the data directory or in the bucket, and their links stop working until you switch back. Nothing is copied.

## Repository

| Path | What |
| --- | --- |
| `packages/protocol` | The IRC protocol as values: Lines in and out, ISUPPORT, casemapping, CTCP, formatting, and links |
| `packages/client` | The Client, iirc's pure understanding of one Network, and its transcript test kit |
| `packages/outbox` | Pacing: which Line leaves next, and when |
| `packages/timelines` | Timelines as a fold over News |
| `packages/link-rules` | What a link's Preview is, worked out from its address, and the hosts it reads from and frames |
| `packages/frontend` | The web frontend's core: what it shows, as plain data and reducers |
| `packages/api` | The HTTP API every Frontend uses, as Schemas and typed errors |
| `packages/runtime` | The Runtime, and the ports it drives Clients through: Transport, Journal, Vault, and Clock |
| `packages/timeline-store` | The Timeline store port and its laws |
| `packages/byte-store` | The byte store port and its laws |
| `packages/transport-bun` | The production Transport: TCP and TLS on Bun |
| `packages/journal-sqlite` | The production Journal: Entries in SQLite |
| `packages/vault-file` | The production Vault: Credentials in a `0600` file |
| `packages/timeline-store-sqlite` | The production Timeline store, in SQLite |
| `packages/byte-store-s3` | The byte store in an S3-compatible bucket |
| `packages/uploads` | Uploads: their contract, the service, the upload store, and the link listener |
| `packages/daemon` | The Daemon: wires it all together and serves the API |
| `apps/iirc` | The `iirc` executable |
| `apps/web` | The web frontend: React over its core, built with Vite |
| `fixtures/transcripts` | Real Sessions on Ergo and ngircd, replayed in the tests |
| `fixtures/nicks` | How a nick is read, as data two packages' tests run |
| `fixtures/themes` | Real terminal theme files, for the theme importer's tests |

| Document                    | Read it for                              |
| --------------------------- | ---------------------------------------- |
| `VISION.md`                 | What iirc is for, and how we build it    |
| `GLOSSARY.md`               | What each word means here                |
| `docs/adr/`                 | Decisions and why                        |
| `docs/agents/`              | How the agent skills use this repository |
| `docs/irc-docs-2026-10-26/` | The IRC protocol documents we work from  |
| `AGENTS.md`                 | Instructions for every agent             |
