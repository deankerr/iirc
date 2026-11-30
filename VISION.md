# Vision

iirc is an always-on IRC client you can build on: a library, a headless Daemon, and a web frontend, each good enough to stand alone.

IRC is an open protocol with decades of history and a living standards effort in IRCv3, yet its modern clients still leave room at the top. The field is wide open. We intend to be best in class.

## What we are building

1. **The library.** A modular IRC client library. Its protocol core is pure and does no I/O. Runtime concerns such as transports, negotiation, and reconnection compose on top. Take as much of it as a project needs and leave the rest.
2. **The Daemon.** It stays connected and remembers everything while your devices come and go. It composes the library's packages and adds durability, Configuration, and a typed API that every Frontend uses on equal terms. How a Frontend presents what it reads is its own to decide.
3. **The web frontend.** A fast, keyboard-first interface: terminal-chic, built for 2026. It is dense and calm on a desktop, and at home on a phone.

The split is the point. Each component is meant for use in other projects, so none of them may depend on what sits above it.

## Who it is for

It is first a daily driver for its Owner across many devices, held to a public standard. Shared, multi-user hosting is a far-future concern and does not shape today's design.

iirc is MIT licensed. We will publish the library once it has earned a stable API, and there is no rush.

## How we build

- **Effect-pilled.** Effect owns errors, concurrency, resources, and dependencies, and its standard library comes before code of our own. It wins where it overlaps Bun.
- **Parse, don't validate.** Bytes from the network and input from frontends become precise types at the boundary. A value that exists is a value that is valid, and that goes for outbound lines too: an IRC line that cannot be sent safely cannot be constructed.
- **Don't sync state. Derive it.** A fact is kept in one place, and whatever depends on it is computed from it, never copied and kept in step.
- **Deep modules.** Small interfaces hide real work. The library is cut into packages a project can take alone, and elsewhere a module needs no package of its own.
- **Contract-driven.** Schemas define the boundaries first, and implementations follow. `HttpApi` is the primary surface. Other transports, such as Effect RPC or a wire format of our own, are adapters over the same contract.
- **Agent-drivable and observable from the start.** Everything the Daemon can do is reachable through its API, and everything it knows can be inspected, except Credentials. An agent can run a real Daemon on a real Network, see exactly what happened, and check its own work. We build this first because it is what makes everything else fast.
- **Usable first, and secure in proportion.** A feature is built to be fast and pleasant, then hardened where an attack could cost the Owner something. We defend against hostile Networks and text, not the Owner's own software.
- **Refine before adding.** Making what is built right comes before anything new, and the order bends to what the Owner finds in daily use.

## The core

What is novel in iirc is its core: a pure Client beside a Journal that records everything. These principles were written for it and hold there in full. The rest of iirc borrows them where they help.

- **The Journal is the truth.** It is an append-only record of what happened. The Client's state and Configuration are projections of it that can be rebuilt, and finite lifecycles are pure folds over it.
- **The RFC protocol is the floor.** Any Ircd that speaks RFC 1459 and 2812 gets at least base support, and nothing core depends on an IRCv3 capability. Beyond that, features arrive by progressive enhancement, when they are worth their cost, which is a high bar for anything that needs polling. An IRCv3 draft waits until it is ratified, or until something cannot be done well without it.
- **Hostile input is the normal case.** Networks and Users can send anything. Bad input never takes down a Connection, loses a Message, or reaches another system as a command.
- **Prove it against the real thing.** Shared conformance vectors, fuzzing, and real networks matter more than fakes.

## Core stack

Bun, TypeScript, and Effect, with Ultracite as the fence. The local protocol documents in `docs/irc-docs-2026-10-26/` are our reference for IRC. We choose everything else when we reach it, and we are free to try more than one option. The web frontend is React over Effect.

## Not now

These are not rejections. They wait until something real needs them:

- Multi-user hosting
- DCC
- A plugin or scripting system
- Serving IRC to other clients, as a bouncer does
- End-to-end encryption

## Keeping this document

This document holds goals and principles. Change it when the direction changes, and keep it short enough to reread.
