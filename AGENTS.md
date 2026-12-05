# iirc

@VISION.md

# Effect and Bun

When adding anything new, search Effect for each piece before writing it, then Bun. Effect's standard library reaches well past effects: predicates, orderings, collections, strings, durations, dates, parsing, caching, retries, concurrency, resources, HTTP, DNS, addresses. Use it in the web app as freely as in the Daemon, and a module Effect marks unstable as readily as any other.

- **Effect:** `node_modules/.bun/node_modules/effect/` is the reference, since the web describes other versions. `AGENTS.md` is its guide, `ai-docs/src/index.md` indexes its worked examples, and `src/` holds one file per module.
- **Bun:** `node_modules/.bun/node_modules/bun-types/docs/runtime/bun-apis.mdx` indexes its APIs, each with a page under `docs/`.
- **Where one of them has it and falls short,** say why beside the code that replaces it.

# Docs

- **Document only what the code cannot show:** a measurement, a quirk of a runtime or a site, a reason.
- **Say a thing once,** in the place that owns it.
- **Describe what is; rewrite, don't append.** Exact types live in `src/`, and an edge case in a test named for it.

# Agent skills

## Issue tracker

GitHub Issues. See `docs/agents/issue-tracker.md`.

## Triage labels

See `docs/agents/triage-labels.md`.

## Pull requests

Open every pull request with the `pr` skill.
