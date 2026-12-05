# iirc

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
