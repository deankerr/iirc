import { Database } from "bun:sqlite";
import { rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { BunFileSystem } from "@effect/platform-bun";
import { Instant, IntentId, MessageId } from "@iirc/client";
import { holds } from "@iirc/runtime/testing";
import type { TimelineStoreService } from "@iirc/timeline-store";
import { timelineStoreLaws } from "@iirc/timeline-store/testing";
import { SearchText, emptyDirectory, searchFolding, step, timelineIdOf } from "@iirc/timelines";
import type { Change, Position } from "@iirc/timelines";
import { Effect, Logger, Option, References, Schema } from "effect";
import type { Scope } from "effect";
import { describe, expect, it } from "vitest";

import { makeSqliteTimelineStore } from "./sqlite-timeline-store.ts";

// No logger, so what the code under test logs is not printed over the test run.
const quiet = Logger.layer([]);

// A directory for one test, removed when its Scope ends.
const temporaryDirectory = Effect.acquireRelease(
  Effect.promise(async () => await mkdtemp(path.join(tmpdir(), "iirc-timeline-store-sqlite-"))),
  (directory) =>
    Effect.promise(async () => {
      await rm(directory, { force: true, recursive: true });
    })
);

const temporaryFile = temporaryDirectory.pipe(
  Effect.map((directory) => path.join(directory, "views.sqlite"))
);

const opened = (file: string) =>
  makeSqliteTimelineStore(file).pipe(Effect.provide(BunFileSystem.layer));

const freshStore = temporaryFile.pipe(Effect.flatMap(opened));

const run = async <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  await Effect.runPromise(Effect.scoped(effect).pipe(Effect.provide(quiet)));

// Opens the file in a Scope of its own, so it is closed again when `use` is done.
const using = <A, E>(file: string, use: (store: TimelineStoreService) => Effect.Effect<A, E>) =>
  Effect.scoped(opened(file).pipe(Effect.flatMap(use)));

const libera = "libera";
const t0 = 1_762_560_000_000;
const at = (ms: number) => Instant.make(t0 + ms);
const position = (ms: number, sequence: number, n = 0): Position => ({ at: at(ms), n, sequence });
const network = timelineIdOf(1, 0, 0);
const channel = timelineIdOf(1, 0, 1);
const other = timelineIdOf(1, 0, 2);

const said = (
  sequence: number,
  text: string,
  id?: string
): Extract<Change, { readonly _tag: "Added" }> => ({
  _tag: "Added",
  content: {
    _tag: "Message",
    answers: MessageId.make("abc"),
    at: { _tag: "Known", at: at(sequence), from: "ircd", value: at(sequence) },
    bot: false,
    context: undefined,
    id:
      id === undefined
        ? { _tag: "Unknown" }
        : { _tag: "Known", at: at(sequence), from: "ircd", value: MessageId.make(id) },
    kind: "Privmsg",
    live: true,
    nicks: [],
    ours: { delivery: { _tag: "Pending" }, intent: IntentId.make(`intent-${text}`) },
    prefix: undefined,
    sender: "iirc",
    tags: [["+reply", "abc"]],
    target: "#a",
    text,
  },
  ignored: [],
  intent: IntentId.make(`intent-${text}`),
  level: undefined,
  messageId: id === undefined ? undefined : MessageId.make(id),
  network: libera,
  position: position(sequence, sequence),
  sequence,
  timeline: channel,
});

// Something someone else said, which counts as unread.
const heard = (
  sequence: number,
  text: string,
  timeline = channel
): Extract<Change, { readonly _tag: "Added" }> => ({
  _tag: "Added",
  content: {
    _tag: "Message",
    answers: undefined,
    at: { _tag: "Known", at: at(sequence), from: "ircd", value: at(sequence) },
    bot: false,
    context: undefined,
    id: { _tag: "Unknown" },
    kind: "Privmsg",
    live: true,
    nicks: [],
    ours: undefined,
    prefix: undefined,
    sender: "peer",
    tags: [],
    target: "#a",
    text,
  },
  ignored: [],
  intent: undefined,
  level: "Message",
  messageId: undefined,
  network: libera,
  position: position(sequence, sequence, 1),
  sequence,
  timeline,
});

// What the Network said of nothing Self sent, which belongs to its own Timeline.
const replied = (sequence: number): Change => ({
  _tag: "Added",
  content: {
    _tag: "Activity",
    activity: {
      _tag: "StandardReply",
      code: "INVALID_TARGET",
      command: "CHATHISTORY",
      context: ["LATEST", "#nope"],
      description: "Unknown target",
      kind: "FAIL",
    },
    at: { _tag: "Known", at: at(sequence), from: "receipt", value: at(sequence) },
    id: { _tag: "Unknown" },
    live: true,
  },
  ignored: [],
  intent: undefined,
  level: "Activity",
  messageId: undefined,
  network: libera,
  position: position(sequence, sequence, 2),
  sequence,
  timeline: network,
});

// A CTCP request, with the answer Self sent, a reply, an answer that never left, and the
// Owner's own PING and its reply with the round trip, and an invitation, in the Network's
// own Timeline.
const asked = (sequence: number): readonly Change[] =>
  (
    [
      {
        _tag: "CtcpRequest",
        answer: { _tag: "Answered", text: "1 2" },
        args: "1 2",
        command: "PING",
        nick: "peer",
        target: "iirc",
      },
      {
        _tag: "CtcpReply",
        args: "irssi",
        command: "VERSION",
        nick: "peer",
        roundTrip: null,
        target: "iirc",
      },
      { _tag: "CtcpUnsent", command: "PING", nick: "peer", target: "iirc" },
      { _tag: "CtcpSent", args: "1", command: "PING", nick: "peer" },
      {
        _tag: "CtcpReply",
        args: "1",
        command: "PING",
        nick: "peer",
        roundTrip: 250,
        target: "iirc",
      },
      { _tag: "Invited", by: "peer", channel: "#elsewhere" },
      { _tag: "AccountChanged", account: "peerly", nick: "peer" },
      { _tag: "AccountChanged", account: null, nick: "peer" },
    ] as const
  ).map((activity, index) => ({
    _tag: "Added",
    content: {
      _tag: "Activity",
      activity,
      at: { _tag: "Known", at: at(sequence), from: "receipt", value: at(sequence) },
      id: { _tag: "Unknown" },
      live: true,
    },
    ignored: [],
    intent: undefined,
    level: "Activity",
    messageId: undefined,
    network: libera,
    position: position(sequence, sequence, 3 + index),
    sequence,
    timeline: network,
  }));

const marked = (sequence: number, read: number): Change => ({
  _tag: "ReadMarker",
  network: libera,
  read: at(read),
  sequence,
  timeline: channel,
});

// Steps of every kind, each with the directory a real fold gives.
const steps: readonly { readonly through: number; readonly changes: readonly Change[] }[] = [
  {
    changes: [
      {
        _tag: "Described",
        sequence: 1,
        timeline: {
          id: network,
          key: null,
          kind: "Network",
          life: 1,
          name: libera,
          network: libera,
        },
      },
      {
        _tag: "Described",
        sequence: 1,
        timeline: { id: channel, key: "#a", kind: "Channel", life: 1, name: "#a", network: libera },
      },
      {
        _tag: "Described",
        sequence: 1,
        timeline: { id: other, key: "#b", kind: "Channel", life: 1, name: "#B", network: libera },
      },
      { _tag: "Gap", from: position(0, 1), network: libera, sequence: 1, to: undefined },
    ],
    through: 1,
  },
  {
    changes: [said(2, "one", "m1"), said(3, "two"), heard(3, "three"), replied(3), ...asked(3)],
    through: 3,
  },
  {
    changes: [
      {
        _tag: "Confirmed",
        at: { _tag: "Unknown" },
        id: { _tag: "Unknown" },
        intent: IntentId.make("intent-two"),
        messageId: MessageId.make("m2"),
        network: libera,
        nicks: [],
        sequence: 4,
        text: "two!",
      },
      { _tag: "Gap", from: position(0, 1), network: libera, sequence: 4, to: position(4, 4) },
      { _tag: "Merged", from: other, into: channel, network: libera, sequence: 4 },
      marked(4, 2),
    ],
    through: 4,
  },
];

const directoryAt = (through: number) =>
  step(emptyDirectory, {
    at: at(through),
    life: 1,
    network: libera,
    news: [{ _tag: "SessionBegan", at: at(through), nick: "iirc" }],
    sequence: through,
  }).directory;

const applyAll = (store: TimelineStoreService) =>
  Effect.gen(function* () {
    yield* store.reset(1);

    for (const each of steps) {
      yield* store.apply({ ...each, directory: directoryAt(each.through) });
    }
  });

// Everything a reader can see of the store.
const everything = (store: TimelineStoreService) =>
  Effect.gen(function* () {
    return {
      changed: yield* store.changedAfter(undefined),
      directory: yield* store.directory,
      folded: yield* store.folded,
      gaps: yield* store.gaps(libera, {}),
      located: yield* store.locate(libera, 3),
      merged: yield* store.window(other, { _tag: "Before" }, 10),
      searched: yield* store.search({ limit: 10, text: SearchText.make("two") }),
      timelines: yield* store.timelines(libera),
      window: yield* store.window(channel, { _tag: "Around", position: position(3, 3) }, 1),
    };
  });

const raw = (file: string, statement: string) => {
  const database = new Database(file);

  database.run(statement);
  database.close();
};

describe("the SQLite Timeline store", () => {
  it.each(timelineStoreLaws)("$name", async (law) => {
    await expect(run(holds(law, freshStore))).resolves.toBeUndefined();
  });
});

describe("reopening the file", () => {
  it("reads everything as it was before it was closed", async () => {
    await run(
      Effect.gen(function* () {
        const file = yield* temporaryFile;

        const before = yield* using(file, (store) =>
          applyAll(store).pipe(Effect.andThen(everything(store)))
        );

        const after = yield* using(file, everything);

        expect(before.folded).toStrictEqual({ through: 4, version: 1 });
        expect(Option.isSome(before.merged)).toBeTruthy();
        expect({
          kept: [
            "StandardReply",
            "CtcpRequest",
            "CtcpReply",
            "CtcpUnsent",
            "CtcpSent",
            "Invited",
            "AccountChanged",
          ].map((tag) =>
            before.changed.items.some(
              (item) => item.content._tag === "Activity" && item.content.activity._tag === tag
            )
          ),
          roundTrips: before.changed.items.flatMap((item) =>
            item.content._tag === "Activity" && item.content.activity._tag === "CtcpReply"
              ? [item.content.activity.roundTrip]
              : []
          ),
        }).toStrictEqual({
          kept: [true, true, true, true, true, true, true],
          roundTrips: [null, 250],
        });
        expect(after).toStrictEqual(before);
      })
    );
  });

  it("folds its search again when it was folded another way, and keeps everything else", async () => {
    const result = await run(
      Effect.gen(function* () {
        const file = yield* temporaryFile;

        yield* using(file, applyAll);
        const before = yield* using(file, everything);

        // An index and senders as another folding would have kept them.
        const database = new Database(file);

        database.run("UPDATE folded SET folding = 'simple-lower/0.0'");
        database.run("INSERT INTO search (search) VALUES ('delete-all')");

        for (const { id } of database.query<{ id: number }, []>("SELECT id FROM items").all()) {
          database.run("INSERT INTO search (rowid, text) VALUES (?, 'stale text')", [id]);
        }

        database.run("UPDATE items SET sender = 'nobody' WHERE sender IS NOT NULL");
        database.close();

        const after = yield* using(file, everything);

        const found = yield* using(file, (store) =>
          Effect.all({
            byOld: store.search({ limit: 10, text: SearchText.make("stale") }),
            bySender: store.search({ from: "PEER", limit: 10, text: SearchText.make("THREE") }),
          })
        );

        const folding = new Database(file, { readonly: true })
          .query("SELECT folding FROM folded")
          .get();

        return {
          after,
          before,
          byOld: found.byOld.length,
          bySender: found.bySender.length,
          folding,
          searched: after.searched.length,
        };
      })
    );

    expect(result.after).toStrictEqual(result.before);
    expect({ ...result, after: undefined, before: undefined }).toStrictEqual({
      after: undefined,
      before: undefined,
      byOld: 0,
      bySender: 1,
      folding: { folding: searchFolding },
      searched: 1,
    });
  });

  it("folds an index folded under the lower-case scheme again, and finds a letter whatever its accent", async () => {
    const result = await run(
      Effect.gen(function* () {
        const file = yield* temporaryFile;

        yield* using(file, (store) =>
          Effect.gen(function* () {
            yield* store.reset(1);

            for (const each of steps.slice(0, 1)) {
              yield* store.apply({ ...each, directory: directoryAt(each.through) });
            }

            yield* store.apply({
              changes: [heard(2, "Caf\u00E9 cr\u00E8me")],
              directory: directoryAt(2),
              through: 2,
            });
          })
        );

        // The index and senders as the lower-case scheme kept them, accents and all.
        const database = new Database(file);

        database.run("UPDATE folded SET folding = 'simple-lower/17.0'");
        database.run("INSERT INTO search (search) VALUES ('delete-all')");

        for (const { id } of database
          .query<{ id: number }, []>("SELECT id FROM items WHERE sender IS NOT NULL")
          .all()) {
          database.run("INSERT INTO search (rowid, text) VALUES (?, 'caf\u00E9 cr\u00E8me')", [id]);
        }

        database.close();

        const found = yield* using(file, (store) =>
          store.search({ limit: 10, text: SearchText.make("cafe creme") })
        );

        return found.map((item) => (item.content._tag === "Message" ? item.content.text : ""));
      })
    );

    expect(result).toStrictEqual(["Caf\u00E9 cr\u00E8me"]);
  });
});

// Applies every step, spoils the file while it is closed, and opens it again: what it reads
// then, and how far it folds once given every step again.
const spoiled = async (spoil: (file: string) => void) =>
  await run(
    Effect.gen(function* () {
      const file = yield* temporaryFile;

      yield* using(file, applyAll);
      spoil(file);

      const { folded, timelines } = yield* using(file, everything);

      yield* using(file, applyAll);
      const again = yield* using(file, (store) => store.folded);

      return { again: again.through, folded, timelines };
    })
  );

// It reads as a store that was never applied to, and keeps what it is given.
const madeAgain = { again: 4, folded: { through: undefined, version: undefined }, timelines: [] };

const removed = (file: string) => {
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(`${file}${suffix}`, { force: true });
  }
};

// A file as a projection of another shape leaves it: folded another way, its Messages' content
// without `nicks`, which the codec asks for.
const undecodable = (file: string) => {
  raw(file, "UPDATE folded SET folding = 'simple-lower/0.0'");
  raw(
    file,
    `UPDATE items SET content = json_remove(content, '$.nicks')
     WHERE json_extract(content, '$._tag') = 'Message'`
  );
};

describe("a file it cannot use", () => {
  it("makes a file of another layout again", async () => {
    await expect(
      spoiled((file) => {
        raw(file, "PRAGMA user_version = 99");
      })
    ).resolves.toStrictEqual(madeAgain);
  });

  it("makes a file of this layout's version whose table lacks a column again", async () => {
    await expect(
      spoiled((file) => {
        raw(file, "ALTER TABLE folded DROP COLUMN version");
      })
    ).resolves.toStrictEqual(madeAgain);
  });

  it("makes a file whose directory does not decode again", async () => {
    await expect(
      spoiled((file) => {
        raw(file, `UPDATE folded SET directory = '{"networks":"nope"}'`);
      })
    ).resolves.toStrictEqual(madeAgain);
  });

  it("makes a database that is not a store again", async () => {
    await expect(
      spoiled((file) => {
        removed(file);
        raw(file, "CREATE TABLE notes (body TEXT)");
      })
    ).resolves.toStrictEqual(madeAgain);
  });

  it("makes a file that is not a database again", async () => {
    await expect(
      spoiled((file) => {
        removed(file);
        writeFileSync(file, "this is not a database, it is a long lie".repeat(50));
      })
    ).resolves.toStrictEqual(madeAgain);
  });

  it("makes a file folded another way whose items do not decode again, keeping nothing of it", async () => {
    const result = await run(
      Effect.gen(function* () {
        const file = yield* temporaryFile;

        yield* using(file, applyAll);
        undecodable(file);

        const warnings: unknown[] = [];

        const seen = yield* using(file, (store) =>
          Effect.all({
            changed: store.changedAfter(undefined),
            folded: store.folded,
            searched: store.search({ limit: 10, text: SearchText.make("two") }),
            timelines: store.timelines(libera),
          })
        ).pipe(
          Effect.provide(
            Logger.layer([
              Logger.make(({ fiber, logLevel, message }) => {
                if (logLevel === "Warn") {
                  warnings.push({
                    file: fiber.getRef(References.CurrentLogAnnotations).file,
                    message,
                  });
                }
              }),
            ])
          )
        );

        return { ...seen, changed: seen.changed.items.length, file, warnings };
      })
    );

    expect(result).toStrictEqual({
      changed: 0,
      file: result.file,
      folded: { through: undefined, version: undefined },
      searched: [],
      timelines: [],
      warnings: [
        {
          file: result.file,
          message: ["The Timeline store's items do not decode, so it is made again"],
        },
      ],
    });
  });

  it("fails with TimelineStoreFailed for a path that cannot be opened, and removes nothing", async () => {
    await run(
      Effect.gen(function* () {
        const directory = yield* temporaryDirectory;

        const failure = yield* Effect.scoped(
          opened(path.join(directory, "missing", "views.sqlite"))
        ).pipe(Effect.flip);

        expect(`${failure._tag}: ${failure.reason}`).toContain("TimelineStoreFailed: cannot open");
        expect(failure.reason).toContain("unable to open database file");
        expect(yield* Effect.promise(async () => await readdir(directory))).toStrictEqual([]);
      })
    );
  });
});

// Every row of the file, as SQLite holds it, read without the store.
const rows = (file: string) => {
  const database = new Database(file, { readonly: true });

  const held = ["folded", "timelines", "items", "tombstones", "gaps"].map((table) =>
    database.query(`SELECT * FROM ${table} ORDER BY rowid`).all()
  );

  database.close();

  return held;
};

describe("a store it cannot read now", () => {
  it.each([
    {
      // Every read waits on it.
      lock: (holder: Database) => {
        holder.run("PRAGMA locking_mode = EXCLUSIVE");
        holder.run("BEGIN EXCLUSIVE");
      },
      name: "a store",
      spoil: (_file: string) => {},
      what: "cannot read",
    },
    {
      // In WAL mode reads go on, and only folding its search again waits on it.
      lock: (holder: Database) => {
        holder.run("BEGIN IMMEDIATE");
      },
      name: "a store whose items do not decode",
      spoil: undecodable,
      what: "cannot make the store",
    },
  ])(
    "fails while another connection holds $name locked, and keeps the file as it was",
    async ({ lock, spoil, what }) => {
      await run(
        Effect.gen(function* () {
          const file = yield* temporaryFile;

          yield* using(file, applyAll);
          spoil(file);

          const before = rows(file);
          const holder = new Database(file);

          lock(holder);

          const failure = yield* Effect.scoped(
            makeSqliteTimelineStore(file, { busyTimeout: "50 millis" }).pipe(
              Effect.provide(BunFileSystem.layer)
            )
          ).pipe(Effect.flip);

          holder.run("ROLLBACK");
          holder.close();

          expect(`${failure._tag}: ${failure.reason}`).toContain(`TimelineStoreFailed: ${what}`);
          expect(failure.reason).toContain("database is locked (SQLITE_BUSY)");
          expect(rows(file)).toStrictEqual(before);
        })
      );
    }
  );
});

// What the fixture prints: how far the store folded, or why it stopped.
const folding = Schema.fromJsonString(
  Schema.Union([Schema.Struct({ through: Schema.Int }), Schema.Struct({ reason: Schema.String })])
);

describe("a process with nowhere to make a temporary file", () => {
  // SQLite takes `SQLITE_TMPDIR` first, and cannot name a file in a directory whose path is
  // this long, so the store has nowhere to make one but beside its own file. SQLite reads it
  // once per process, so the store runs in one of its own. SQLite then fails as `SQLITE_ERROR`
  // rather than `SQLITE_IOERR_GETTEMPPATH`, but on the same request for a temporary file.
  it("folds every step, past the inserts that split the items' indexes", async () => {
    const result = await run(
      Effect.gen(function* () {
        const directory = yield* temporaryDirectory;
        const unnamable = path.join(directory, ...Array.from({ length: 6 }, () => "d".repeat(100)));

        yield* Effect.promise(async () => await mkdir(unnamable, { recursive: true }));

        const child = Bun.spawn(
          [
            process.execPath,
            path.join(import.meta.dirname, "fold-messages.fixture.ts"),
            path.join(directory, "views.sqlite"),
            "300",
          ],
          { env: { ...process.env, SQLITE_TMPDIR: unnamable }, stderr: "pipe", stdout: "pipe" }
        );

        const [printed, said] = yield* Effect.promise(
          async () =>
            await Promise.all([
              new Response(child.stdout).text(),
              new Response(child.stderr).text(),
            ])
        );

        // A fixture that dies prints nothing, so what it said instead is the failure.
        return yield* Schema.decodeEffect(folding)(printed).pipe(
          Effect.orElseSucceed(() => ({ reason: said }))
        );
      })
    );

    expect(result).toStrictEqual({ through: 300 });
  });
});
