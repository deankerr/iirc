// The store is derived (ADR 0002), so this adapter never refuses a file: one it cannot use
// is removed and made again, and the Daemon folds the Journal into it from the start.
//
// Every apply is one transaction, run uninterruptibly, so an interrupted apply is kept whole
// or never begun, and a crash leaves SQLite's last commit, which holds `through` and the
// directory with the rows they describe. `@effect/sql-sqlite-bun` runs every statement on
// one connection, and a transaction holds it, so a read never sees part of an apply.
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { Instant } from "@iirc/client";
import type { MessageId } from "@iirc/client";
import {
  TimelineStore,
  TimelineStoreFailed,
  answeredOf,
  botUnread,
  unreadOf,
} from "@iirc/timeline-store";
import type {
  Anchor,
  Applied,
  Changed,
  CollapsedGap,
  Folded,
  Item,
  Overflowed,
  Range,
  Search,
  Summary,
  TimelineStoreService,
  Unread,
} from "@iirc/timeline-store";
import {
  TimelineId,
  answering,
  cursorOf,
  cursorsAfter,
  cursorsFrom,
  delivered,
  emptyDirectory,
  foldForSearch,
  foldSenderForSearch,
  levels,
  searchFolding,
  searchableOf,
  unreadCap,
} from "@iirc/timelines";
import type {
  Change,
  Content,
  DeliveryChange,
  Directory,
  IgnoreMask,
  Level,
  Position,
  Searchable,
} from "@iirc/timelines";
import { Data, Effect, Exit, FileSystem, Layer, Option, Schema, Scope } from "effect";
import type { Duration } from "effect";
import { Reactivity } from "effect/reactivity";
import type { SqlClient } from "effect/sql/SqlClient";
import { SqlError } from "effect/sql/SqlError";
import type { Fragment } from "effect/sql/Statement";

import {
  AnsweredRow,
  CollapsedGapRow,
  ContentRow,
  ContentText,
  DirectoryRow,
  DirectoryText,
  FoldedRow,
  DroppedRow,
  GapRow,
  HiddenRow,
  IgnoredText,
  ItemRow,
  OursRow,
  RemovalRow,
  SummaryRow,
  TombstoneRow,
} from "./codec.ts";

/**
 * The version of the file's layout, in SQLite's `user_version`. A file of any other is
 * made again. It is not the projection's version, which `folded` gives.
 */
const layoutVersion = 12;

const decodeCode = Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String }));

// SQLite's extended result code, such as `SQLITE_IOERR_GETTEMPPATH`, which names the cause
// where the message says only `disk I/O error`. Carried to be read, never decided from.
const codeOf = (native: Error) =>
  Option.match(decodeCode(native), { onNone: () => "", onSome: ({ code }) => ` (${code})` });

// What SQLite itself said, when the error carries it. An SQL error's own message is
// generic, and keeps SQLite's error in its reason's cause. Another error may keep one in
// its cause.
const failed =
  (what: string) => (error: { readonly message: string; readonly cause?: unknown }) => {
    const native = error instanceof SqlError ? error.reason.cause : error.cause;

    return new TimelineStoreFailed({
      reason: `${what}: ${native instanceof Error ? `${native.message}${codeOf(native)}` : error.message}`,
    });
  };

const decodeErrno = Schema.decodeUnknownOption(Schema.Struct({ errno: Schema.Int }));

// SQLite's primary result codes that say a file is not a database, or is damaged. Each is
// read from the native error's number, never its text. Extended codes keep the primary
// code in their low byte.
const damaged = new Set([11, 26]);

/**
 * Whether an SQL failure says the file is damaged or not a database at all, rather than
 * that it could not be reached now, as a lock, a full disk, or a failed read says.
 * @param error - The failure.
 * @returns Whether a store made again is the remedy.
 */
const isDamage = (error: SqlError) =>
  Option.match(decodeErrno(error.reason.cause), {
    onNone: () => false,
    onSome: ({ errno }) => damaged.has(errno % 256),
  });

// The one place the layout is made. Each read is served by an index, named by what it finds.
const layout = [
  `CREATE TABLE folded (
    only INTEGER PRIMARY KEY CHECK (only = 1),
    version INTEGER,
    through INTEGER,
    directory TEXT NOT NULL,
    folding TEXT NOT NULL
  ) STRICT`,
  `CREATE TABLE timelines (
    id TEXT PRIMARY KEY,
    network TEXT NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    key TEXT,
    changed INTEGER NOT NULL,
    read INTEGER,
    head INTEGER,
    unread_highlights INTEGER NOT NULL,
    unread_direct INTEGER NOT NULL,
    unread_messages INTEGER NOT NULL,
    unread_activity INTEGER NOT NULL,
    unread_bot_direct INTEGER NOT NULL,
    unread_bot_messages INTEGER NOT NULL,
    removed INTEGER NOT NULL,
    life INTEGER NOT NULL,
    closed INTEGER
  ) STRICT`,
  "CREATE INDEX timelines_by_network ON timelines (network, id)",
  "CREATE INDEX timelines_by_changed ON timelines (changed, id)",
  // `id` is the item's row, which keeps it however it moves, and which `search` finds it by.
  `CREATE TABLE items (
    id INTEGER PRIMARY KEY,
    timeline TEXT NOT NULL,
    cursor TEXT NOT NULL,
    network TEXT NOT NULL,
    step INTEGER NOT NULL,
    message_id TEXT,
    intent TEXT,
    content TEXT NOT NULL,
    changed INTEGER NOT NULL,
    level TEXT,
    sender TEXT,
    answers TEXT,
    ignored TEXT,
    bot INTEGER NOT NULL,
    UNIQUE (timeline, cursor)
  ) STRICT`,
  "CREATE UNIQUE INDEX items_by_message_id ON items (timeline, message_id) WHERE message_id IS NOT NULL",
  "CREATE INDEX items_by_intent ON items (network, intent) WHERE intent IS NOT NULL",
  "CREATE INDEX items_by_step ON items (network, step, cursor, timeline)",
  // An item an ignore mask hides, `ignored` not null, is in no index a read is served by but
  // the unique ones, which keep it holding its position and message id, and the step's.
  // Each partial index ends in `ignored`, always null there, so SQLite checks the condition
  // from the index alone, and a count or a seek stays covered.
  "CREATE INDEX items_by_changed ON items (changed, timeline, cursor, ignored) WHERE ignored IS NULL",
  // The items no bot said, which each level but a bot's counts, so a bot's never stand between
  // a count and its cap. `bot` is 0 there, so it is not in the key.
  "CREATE INDEX items_by_level ON items (timeline, level, cursor, ignored) WHERE level IS NOT NULL AND ignored IS NULL AND bot = 0",
  // A bot's Messages, which `botDirect` and `botMessages` count apart from the others of their
  // levels. It ends in `bot` too, always 1 there, so a count of them stays covered.
  "CREATE INDEX items_by_bot ON items (timeline, level, cursor, ignored, bot) WHERE bot = 1 AND level IS NOT NULL AND ignored IS NULL",
  "CREATE INDEX items_shown ON items (timeline, cursor, ignored) WHERE ignored IS NULL",
  // What `Unignored` reads: a Network's hidden items, and nothing shown.
  "CREATE INDEX items_hidden ON items (network) WHERE ignored IS NOT NULL",
  // Whether anything shown was added to a Timeline after it was closed, by the step that added it.
  "CREATE INDEX items_by_arrival ON items (timeline, step, ignored) WHERE ignored IS NULL",
  // Each Message's text, folded, by its item's id: an index of its runs of three characters,
  // which holds no copy of the text. The store folds it, so SQLite compares it as it is:
  // its own folding follows other tables beyond ASCII, and the tokenizer offers
  // `remove_diacritics` only with that folding, so `foldForSearch` takes off accents itself.
  `CREATE VIRTUAL TABLE search USING fts5(
    text, content = '', contentless_delete = 1, tokenize = 'trigram case_sensitive 1'
  )`,
  `CREATE TABLE tombstones (
    id TEXT PRIMARY KEY,
    network TEXT NOT NULL,
    into_id TEXT NOT NULL,
    changed INTEGER NOT NULL
  ) STRICT`,
  "CREATE INDEX tombstones_by_into ON tombstones (into_id)",
  "CREATE INDEX tombstones_by_changed ON tombstones (changed, id)",
  `CREATE TABLE gaps (
    network TEXT NOT NULL,
    from_cursor TEXT NOT NULL,
    to_cursor TEXT,
    changed INTEGER NOT NULL,
    PRIMARY KEY (network, from_cursor)
  ) STRICT`,
  "CREATE INDEX gaps_by_changed ON gaps (changed, network, from_cursor)",
  // A Timeline dropped with its Network, kept by id alone, to say it is gone.
  `CREATE TABLE dropped (
    id TEXT PRIMARY KEY,
    network TEXT NOT NULL,
    changed INTEGER NOT NULL,
    life INTEGER NOT NULL
  ) STRICT`,
  "CREATE INDEX dropped_by_changed ON dropped (changed, id)",
  // Each Network's last removal, whether or not it had Timelines.
  `CREATE TABLE removals (
    network TEXT PRIMARY KEY,
    keep INTEGER NOT NULL,
    changed INTEGER NOT NULL,
    life INTEGER NOT NULL
  ) STRICT`,
  "CREATE INDEX removals_by_changed ON removals (changed, network)",
];

const emptyDirectoryText = Schema.encodeSync(DirectoryText)(emptyDirectory);

const createLayout = (sql: SqlClient) =>
  Effect.gen(function* () {
    for (const statement of layout) {
      yield* sql.unsafe(statement);
    }

    yield* sql`
      INSERT INTO folded (only, version, through, directory, folding)
      VALUES (1, NULL, NULL, ${emptyDirectoryText}, ${searchFolding})
    `;
    yield* sql.unsafe(`PRAGMA user_version = ${layoutVersion}`);
  });

/** What a file was found to be. */
type Found = "Empty" | "Ready" | "Unusable";

/**
 * The layout's tables and their columns, each with its declared type, as SQLite's
 * `table_info` gives them, tables by name and columns in the order they were declared.
 */
const columns = [
  "dropped.id TEXT",
  "dropped.network TEXT",
  "dropped.changed INTEGER",
  "dropped.life INTEGER",
  "folded.only INTEGER",
  "folded.version INTEGER",
  "folded.through INTEGER",
  "folded.directory TEXT",
  "folded.folding TEXT",
  "gaps.network TEXT",
  "gaps.from_cursor TEXT",
  "gaps.to_cursor TEXT",
  "gaps.changed INTEGER",
  "items.id INTEGER",
  "items.timeline TEXT",
  "items.cursor TEXT",
  "items.network TEXT",
  "items.step INTEGER",
  "items.message_id TEXT",
  "items.intent TEXT",
  "items.content TEXT",
  "items.changed INTEGER",
  "items.level TEXT",
  "items.sender TEXT",
  "items.answers TEXT",
  "items.ignored TEXT",
  "items.bot INTEGER",
  "removals.network TEXT",
  "removals.keep INTEGER",
  "removals.changed INTEGER",
  "removals.life INTEGER",
  "search.text ",
  "timelines.id TEXT",
  "timelines.network TEXT",
  "timelines.kind TEXT",
  "timelines.name TEXT",
  "timelines.key TEXT",
  "timelines.changed INTEGER",
  "timelines.read INTEGER",
  "timelines.head INTEGER",
  "timelines.unread_highlights INTEGER",
  "timelines.unread_direct INTEGER",
  "timelines.unread_messages INTEGER",
  "timelines.unread_activity INTEGER",
  "timelines.unread_bot_direct INTEGER",
  "timelines.unread_bot_messages INTEGER",
  "timelines.removed INTEGER",
  "timelines.life INTEGER",
  "timelines.closed INTEGER",
  "tombstones.id TEXT",
  "tombstones.network TEXT",
  "tombstones.into_id TEXT",
  "tombstones.changed INTEGER",
].join("\n");

const decodeFolded = Schema.decodeUnknownExit(FoldedRow);
const decodeDirectoryRow = Schema.decodeUnknownExit(DirectoryRow);

// Reads only, so it changes nothing in the file and takes no write lock. A file is unusable
// when its layout or its `folded` row is not this store's, or when SQLite says it is not a
// database or is damaged. Any other failure, such as a lock held too long, fails, and
// leaves the file as it is.
const inspect = (sql: SqlClient): Effect.Effect<Found, SqlError> =>
  Effect.gen(function* () {
    const versions = yield* sql<{
      readonly version: number;
    }>`SELECT user_version AS version FROM pragma_user_version`;

    const objects = yield* sql<{
      readonly count: number;
    }>`SELECT count(*) AS count FROM sqlite_master`;

    const version = versions[0]?.version ?? 0;

    if (version === 0 && objects[0]?.count === 0) {
      return "Empty" as const;
    }

    if (version !== layoutVersion) {
      return "Unusable" as const;
    }

    // Every table and its columns, read from SQLite's own description of them, before any
    // table is queried by the columns the layout gives it. The tables SQLite keeps for the
    // search index are its own, and the index is described by its one column.
    const found = yield* sql<{ readonly column: string }>`
      SELECT tables.name || '.' || info.name || ' ' || info.type AS "column"
      FROM pragma_table_list AS tables, pragma_table_info(tables.name) AS info
      WHERE tables.schema = 'main' AND tables.type IN ('table', 'virtual')
        AND tables.name NOT LIKE 'sqlite~_%' ESCAPE '~'
      ORDER BY tables.name, info.cid
    `;

    if (found.map(({ column }) => column).join("\n") !== columns) {
      return "Unusable" as const;
    }

    const rows = yield* sql`SELECT version, through, directory FROM folded WHERE only = 1`;

    return Exit.isSuccess(decodeFolded(rows[0])) && Exit.isSuccess(decodeDirectoryRow(rows[0]))
      ? ("Ready" as const)
      : ("Unusable" as const);
  }).pipe(Effect.catchIf(isDamage, () => Effect.succeed("Unusable" as const)));

const companions = ["", "-wal", "-shm", "-journal"];

// Removes the file and what SQLite keeps beside it, so it is made again from nothing.
const remove = (filename: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;

    for (const suffix of companions) {
      yield* fs
        .remove(`${filename}${suffix}`, { force: true })
        .pipe(Effect.mapError(failed(`cannot remove ${filename}${suffix}`)));
    }
  });

/** Seams for tests. */
export interface OpenOptions {
  /** How long a statement waits on a lock another connection holds. 5 seconds unless given. */
  readonly busyTimeout?: Duration.Input | undefined;
}

const open = (filename: string, options: OpenOptions) =>
  SqliteClient.make({
    busyTimeout: options.busyTimeout ?? "5 seconds",
    disableWAL: true,
    filename,
  }).pipe(Effect.provide(Reactivity.layer), Effect.mapError(failed(`cannot open ${filename}`)));

/**
 * A step's change, with an item's content encoded, and what it is found by, before its
 * transaction begins.
 */
type Prepared =
  | { readonly _tag: "Other"; readonly change: Exclude<Change, { readonly _tag: "Added" }> }
  | {
      readonly _tag: "Added";
      readonly change: Extract<Change, { readonly _tag: "Added" }>;
      readonly content: string;
      readonly searchable: Searchable | undefined;
      /** The masks that hide it, encoded, or `null` when it is shown. */
      readonly ignored: string | null;
    };

const textOrNull = (value: string | undefined) => value ?? null;

const cursorOrNull = (position: Position | undefined) =>
  position === undefined ? null : cursorOf(position);

/**
 * The content a delivery change leaves of one of ours.
 * @param content - The item's content.
 * @param change - The confirmation, or the news that it never left.
 * @returns The content after it, or `undefined` when it changes nothing.
 */
const deliveredContent = (content: Content, change: DeliveryChange): Content | undefined => {
  if (content._tag !== "Message" || content.ours === undefined) {
    return undefined;
  }

  const delivery = delivered(content.ours.delivery, change);

  return delivery === undefined ? undefined : { ...content, ours: { ...content.ours, delivery } };
};

// Rows are decoded in one go, as one operation, since the Schemas need no services.
const decodeAll = <S extends Schema.Codec<unknown, unknown>>(schema: S, what: string) => {
  const decode = Schema.decodeUnknownExit(Schema.Array(schema));

  return (rows: readonly unknown[]) =>
    Effect.suspend(() => decode(rows)).pipe(Effect.mapError(failed(`cannot decode ${what}`)));
};

// Each decoder is made once, since making one compiles its Schema.
const decodeOurs = decodeAll(OursRow, "one of ours");
const decodeItemRows = decodeAll(ItemRow, "an item");

// An item's row holds where the item it answers stands and what it shows, which the port
// gives as what a Frontend shows of it.
const decodeItems = (rows: readonly unknown[]) =>
  decodeItemRows(rows).pipe(
    Effect.map((decoded) =>
      decoded.map(({ answeredContent, answeredPosition, ...item }): Item => ({
        ...item,
        answered:
          answeredContent === undefined || answeredPosition === undefined
            ? undefined
            : answeredOf(answeredPosition, answeredContent),
      }))
    )
  );

const decodeAnswered = decodeAll(AnsweredRow, "the item a reply answers");
const decodeSummaryRows = decodeAll(SummaryRow, "a Timeline");

/** The column each level is counted in. */
const unreadColumn = {
  activity: "unread_activity",
  botDirect: "unread_bot_direct",
  botMessages: "unread_bot_messages",
  direct: "unread_direct",
  highlights: "unread_highlights",
  messages: "unread_messages",
} as const satisfies { readonly [K in keyof Unread]: string };

// A Timeline's row keeps its counts flat, as columns.
const decodeSummaries = (rows: readonly unknown[]) =>
  decodeSummaryRows(rows).pipe(
    Effect.map((decoded) =>
      decoded.map(
        ({
          highlights,
          direct,
          messages,
          activity,
          botDirect,
          botMessages,
          ...summary
        }): Summary => ({
          ...summary,
          unread: { activity, botDirect, botMessages, direct, highlights, messages },
        })
      )
    )
  );

const decodeDirectory = decodeAll(DirectoryRow, "the directory");
const decodeTombstones = decodeAll(TombstoneRow, "a tombstone");
const decodeDropped = decodeAll(DroppedRow, "a dropped Timeline");
const decodeRemovals = decodeAll(RemovalRow, "a removal");
const decodeGaps = decodeAll(GapRow, "a Gap");
const decodeCollapsed = decodeAll(CollapsedGapRow, "a run of Gaps");
const decodeRead = decodeAll(Schema.Struct({ read: Schema.NullOr(Instant) }), "a Read Marker");
const decodeIds = decodeAll(Schema.Struct({ id: TimelineId }), "a Timeline's id");

const decodeHead = Schema.decodeUnknownExit(
  Schema.Struct({
    beyond: Schema.Literals([0, 1]),
    network: Schema.NullOr(Schema.String),
    timeline: Schema.NullOr(TimelineId),
  })
);

const decodeInto = Schema.decodeUnknownExit(Schema.Struct({ into: Schema.NullOr(TimelineId) }));

const decodeNamed = decodeAll(
  Schema.Struct({ network: Schema.String, timeline: TimelineId }),
  "a Timeline"
);

const decodeRows = decodeAll(Schema.Struct({ id: Schema.Int }), "an item's row");
const decodeHidden = decodeAll(HiddenRow, "a hidden item");
const decodeFolding = decodeAll(Schema.Struct({ folding: Schema.String }), "the folding");

/** An item whose content does not decode by its Schema, found while folding again. */
class Undecodable extends Data.TaggedError("Undecodable") {}

const decodeContentRows = Schema.decodeUnknownExit(Schema.Array(ContentRow));

// Folding again decodes every item, and one that does not decode makes the file one the store
// cannot use, so it fails apart from a failure to read.
const decodeContents = (rows: readonly unknown[]) =>
  Effect.suspend(() => decodeContentRows(rows)).pipe(Effect.mapError(() => new Undecodable()));

/** How many items folding again reads at a time. */
const refoldPage = 1000;

/**
 * Folds what every item is found by again, when the store kept it under another folding
 * than `searchFolding`: each Message's sender, and the search index, made again from the
 * items, in the transaction that opens the store. So no index ever holds text folded two
 * ways, and the Journal need not be folded again. An item that does not decode fails it with
 * `Undecodable`, and the transaction rolls back.
 * @param sql - The store's connection, in a transaction.
 * @returns Whether it folded anything again.
 */
const refold = (sql: SqlClient) =>
  Effect.gen(function* () {
    const [kept] = yield* sql`SELECT folding FROM folded WHERE only = 1`.pipe(
      Effect.flatMap(decodeFolding)
    );

    if (kept?.folding === searchFolding) {
      return false;
    }

    yield* sql`INSERT INTO search (search) VALUES ('delete-all')`;

    let after = 0;

    for (;;) {
      const rows = yield* sql`
        SELECT id, content FROM items WHERE id > ${after} ORDER BY id LIMIT ${refoldPage}
      `.pipe(Effect.flatMap(decodeContents));

      for (const row of rows) {
        const searchable = searchableOf(row.content);

        yield* sql`UPDATE items SET sender = ${textOrNull(searchable?.sender)} WHERE id = ${row.id}`;

        if (searchable !== undefined) {
          yield* sql`INSERT INTO search (rowid, text) VALUES (${row.id}, ${searchable.text})`;
        }
      }

      const last = rows.at(-1);

      if (last === undefined) {
        break;
      }

      after = last.id;
    }

    yield* sql`UPDATE folded SET folding = ${searchFolding} WHERE only = 1`;

    return true;
  });

/**
 * Folds the search again, as `refold` does, with a warning in the log when it did.
 * @param sql - The store's connection, in a transaction.
 * @param filename - The file, named in the warning.
 * @returns Nothing, once folded.
 */
const refolded = (sql: SqlClient, filename: string) =>
  refold(sql).pipe(
    Effect.flatMap((folded) =>
      folded
        ? Effect.logWarning(
            "The Timeline store's search was folded another way, so it is folded again"
          ).pipe(Effect.annotateLogs({ file: filename, folding: searchFolding }))
        : Effect.void
    )
  );

/**
 * Text as a phrase of a full-text query: one string, its quotes doubled, so nothing in it
 * is an operator, a column, or a prefix. The trigram index finds a phrase wherever it
 * stands in the text, so this is a search for it as a run of characters.
 * @param text - The text, folded.
 * @returns The query.
 */
const phraseOf = (text: string) => `"${text.replaceAll('"', '""')}"`;

/**
 * A row of a window: its first names the Timeline and its Network, and the rest are items
 * on a side.
 */
interface WindowText {
  readonly side: unknown;
  readonly beyond: unknown;
  readonly timeline: unknown;
  readonly network: unknown;
}

/** Which items of a Timeline a read takes, by cursor. */
type Bound =
  | { readonly _tag: "All" }
  | { readonly _tag: "Below" | "AtOrBelow" | "Above" | "AtOrAbove"; readonly cursor: string };

/** One side of a window: the items it reads, nearest the position first, and how many. */
interface Side {
  readonly bound: Bound;
  readonly descending: boolean;
  readonly limit: number;
}

/**
 * How a window is read. `Before` and `After` read the side they show, one past what they
 * show, so they know whether more lie beyond it, and with a position, whether any lie on
 * the other side. `Around` reads both sides one past what it can show of each.
 */
type Plan =
  | {
      readonly _tag: "OneSide";
      readonly anchor: Extract<Anchor, { readonly _tag: "Before" | "After" }>;
      readonly shown: Side;
      readonly other: Bound | undefined;
    }
  | { readonly _tag: "BothSides"; readonly before: Side; readonly from: Side };

const all: Bound = { _tag: "All" };

const planOf = (anchor: Anchor, size: number): Plan => {
  const cursor = anchor.position === undefined ? undefined : cursorOf(anchor.position);

  switch (anchor._tag) {
    case "Before": {
      return {
        _tag: "OneSide",
        anchor,
        other: cursor === undefined ? undefined : { _tag: "AtOrAbove", cursor },
        shown: {
          bound: cursor === undefined ? all : { _tag: "Below", cursor },
          descending: true,
          limit: size + 1,
        },
      };
    }

    case "After": {
      return {
        _tag: "OneSide",
        anchor,
        other: cursor === undefined ? undefined : { _tag: "AtOrBelow", cursor },
        shown: {
          bound: cursor === undefined ? all : { _tag: "Above", cursor },
          descending: false,
          limit: size + 1,
        },
      };
    }

    case "Around": {
      const at = cursorOf(anchor.position);

      return {
        _tag: "BothSides",
        before: { bound: { _tag: "Below", cursor: at }, descending: true, limit: size + 1 },
        from: { bound: { _tag: "AtOrAbove", cursor: at }, descending: false, limit: size + 1 },
      };
    }

    default: {
      return anchor satisfies never;
    }
  }
};

/** A window's items in position order, and whether more lie beyond each end. */
interface Read<T> {
  readonly items: readonly T[];
  readonly earlier: boolean;
  readonly later: boolean;
}

/**
 * A `Before` or `After` window from the side it shows.
 * @param anchor - The window's anchor.
 * @param size - How many items it shows.
 * @param shown - The side it shows, nearest the position first, one past `size` if there are more.
 * @param beyond - Whether any items lie on the other side of the position.
 * @returns The window.
 */
const oneSide = <T>(
  anchor: Extract<Anchor, { readonly _tag: "Before" | "After" }>,
  size: number,
  shown: readonly T[],
  beyond: boolean
): Read<T> =>
  anchor._tag === "Before"
    ? { earlier: shown.length > size, items: shown.slice(0, size).toReversed(), later: beyond }
    : { earlier: beyond, items: shown.slice(0, size), later: shown.length > size };

/**
 * An `Around` window: as many items from the position on as before it, and more from either
 * side when the other runs out. Each side was read one past `size`, which is all this needs.
 * @param size - How many items it shows.
 * @param before - The items before the position, nearest first.
 * @param from - The items from the position on, nearest first.
 * @returns The window.
 */
const bothSides = <T>(size: number, before: readonly T[], from: readonly T[]): Read<T> => {
  const later = Math.min(from.length, size - Math.min(before.length, Math.floor(size / 2)));
  const earlier = Math.min(before.length, size - later);

  return {
    earlier: before.length > earlier,
    items: [...before.slice(0, earlier).toReversed(), ...from.slice(0, later)],
    later: from.length > later,
  };
};

const query = <A>(what: string, rows: Effect.Effect<A, SqlError | TimelineStoreFailed>) =>
  rows.pipe(
    Effect.catchTag("SqlError", (error) => Effect.fail(failed(`cannot read ${what}`)(error)))
  );

const encodeIgnored = (masks: readonly IgnoreMask[]) =>
  masks.length === 0
    ? Effect.succeed(null)
    : Schema.encodeEffect(IgnoredText)(masks).pipe(
        Effect.mapError(failed("cannot encode an item's ignore masks"))
      );

const prepare = (changes: readonly Change[]) =>
  // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach takes the iterable first; it has no thisArg.
  Effect.forEach(changes, (change) =>
    change._tag === "Added"
      ? Effect.all({
          content: Schema.encodeEffect(ContentText)(change.content).pipe(
            Effect.mapError(failed("cannot encode an item"))
          ),
          ignored: encodeIgnored(change.ignored),
        }).pipe(
          Effect.map(({ content, ignored }): Prepared => ({
            _tag: "Added",
            change,
            content,
            ignored,
            searchable: searchableOf(change.content),
          }))
        )
      : Effect.succeed<Prepared>({ _tag: "Other", change })
  );

const encodeDirectory = (directory: Directory) =>
  Schema.encodeEffect(DirectoryText)(directory).pipe(
    Effect.mapError(failed("cannot encode the directory"))
  );

/**
 * Opens a Timeline store in a SQLite file, creating it when it does not exist, and making
 * it again when it is not a store of this layout or does not decode. It is closed when the
 * Scope ends.
 * @param filename - The path of the database file.
 * @param options - Seams for tests.
 * @returns The store.
 */
export const makeSqliteTimelineStore = (
  filename: string,
  options: OpenOptions = {}
): Effect.Effect<TimelineStoreService, TimelineStoreFailed, Scope.Scope | FileSystem.FileSystem> =>
  Effect.gen(function* () {
    // A path that cannot be opened, or a file that cannot be read now, is a failure, and
    // nothing is removed. A file that is not a store of this layout, or is damaged, is
    // derived, so it is made again.
    const found = yield* Effect.scoped(
      open(filename, options).pipe(
        Effect.flatMap((sql) =>
          inspect(sql).pipe(Effect.mapError(failed(`cannot read ${filename}`)))
        )
      )
    );

    if (found === "Unusable") {
      yield* Effect.logWarning(
        "The Timeline store is not of this layout, so it is made again"
      ).pipe(Effect.annotateLogs({ file: filename }));
      yield* remove(filename);
    }

    const changedWhileOpened = Effect.fail(
      new TimelineStoreFailed({ reason: `${filename} changed while it was opened` })
    );

    const store = yield* Effect.scope;

    // Opens the connection the store keeps, in a Scope of its own, and makes the layout or
    // folds the search again in the transaction that opens it. An item that does not decode
    // rolls that transaction back whole and closes the connection, so nothing of the file is
    // half folded and it can be removed.
    const connect = Effect.gen(function* () {
      const connection = yield* Scope.fork(store);
      const sql = yield* open(filename, options).pipe(Scope.provide(connection));

      // A derived store may lag after a power failure, never run ahead of what it says it
      // folded: `through` commits with the rows it describes. So commits need not wait for
      // the disk, as the Journal's do.
      yield* sql`PRAGMA synchronous = NORMAL`.pipe(Effect.mapError(failed("cannot configure")));
      // SQLite's temporary files are kept in memory, so the store asks for no directory but
      // its own. An apply's `INSERT INTO items … RETURNING id` keeps a statement journal,
      // which SQLite otherwise spills to a temporary file past 64 KiB, as when several of
      // `items`' indexes split their pages in one insert. With nowhere to make one, that
      // insert fails with `SQLITE_IOERR_GETTEMPPATH`.
      yield* sql`PRAGMA temp_store = MEMORY`.pipe(Effect.mapError(failed("cannot configure")));
      yield* sql
        .withTransaction(
          inspect(sql).pipe(
            Effect.flatMap(
              (now): Effect.Effect<void, SqlError | TimelineStoreFailed | Undecodable> => {
                switch (now) {
                  case "Empty": {
                    return createLayout(sql);
                  }

                  case "Ready": {
                    return refolded(sql, filename);
                  }

                  case "Unusable": {
                    return changedWhileOpened;
                  }

                  default: {
                    return now satisfies never;
                  }
                }
              }
            )
          )
        )
        .pipe(
          Effect.catchTags({
            SqlError: (error) => Effect.fail(failed("cannot make the store")(error)),
            Undecodable: (error) =>
              Scope.close(connection, Exit.void).pipe(Effect.andThen(Effect.fail(error))),
          })
        );

      return sql;
    });

    // A file whose items do not decode is made again from nothing, once.
    const sql = yield* connect.pipe(
      Effect.catchTag("Undecodable", () =>
        Effect.logWarning("The Timeline store's items do not decode, so it is made again").pipe(
          Effect.annotateLogs({ file: filename }),
          Effect.andThen(remove(filename)),
          Effect.andThen(connect),
          Effect.catchTag("Undecodable", () => changedWhileOpened)
        )
      )
    );

    yield* sql`PRAGMA journal_mode = WAL`.pipe(Effect.mapError(failed("cannot configure")));

    // A read that takes more than one statement holds the connection, so it reads one state.
    const reading = <A>(what: string, effect: Effect.Effect<A, SqlError | TimelineStoreFailed>) =>
      sql
        .withTransaction(effect)
        .pipe(
          Effect.catchTag("SqlError", (error) => Effect.fail(failed(`cannot read ${what}`)(error)))
        );

    const foldedRow = query(
      "how far it has folded",
      sql`SELECT version, through FROM folded WHERE only = 1`
    ).pipe(
      Effect.flatMap((rows) =>
        Schema.decodeUnknownEffect(FoldedRow)(rows[0]).pipe(
          Effect.mapError(failed("cannot decode how far it has folded"))
        )
      )
    );

    // Whether a Timeline is closed: it was, and no item shown stands in it from a later
    // step, which `items_by_arrival` finds with one seek.
    const isClosed = sql`
      (timelines.closed IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM items WHERE items.timeline = timelines.id AND items.step > timelines.closed
          AND items.ignored IS NULL
      ))
    `;

    // Whether a Timeline is listed: a Direct Message Timeline opens on an item, so one with
    // none shown holds only what is hidden, and is listed once something in it is shown,
    // which `items_shown` finds with one seek.
    const isListed = sql`
      (timelines.kind <> 'Direct' OR EXISTS (
        SELECT 1 FROM items WHERE items.timeline = timelines.id AND items.ignored IS NULL
      ))
    `;

    // Timelines, each with the position of its last item shown, which `items_shown` finds.
    const summaries = (where: Fragment, order: Fragment) => sql`
      SELECT id, network, kind, name, key, changed, read, head, removed, life,
        unread_highlights AS highlights, unread_direct AS direct,
        unread_messages AS messages, unread_activity AS activity,
        unread_bot_direct AS botDirect, unread_bot_messages AS botMessages,
        (SELECT max(cursor) FROM items WHERE items.timeline = timelines.id
          AND items.ignored IS NULL) AS latest,
        ${isClosed} AS closed
      FROM timelines ${where} ${order}
    `;

    // The item a reply answers is found in its Timeline by `items_by_message_id`, one seek
    // for each item read, so a read stays bounded by the items it gives.
    const columnsOf = (from: string) => {
      const of = (column: string) => sql(`${from}.${column}`);

      const answeredBy = (column: string) => sql`
        (SELECT ${sql(`answered.${column}`)} FROM items AS answered
          WHERE answered.timeline = ${of("timeline")} AND answered.message_id = ${of("answers")}
            AND answered.ignored IS NULL)
      `;

      return sql`${of("timeline")} AS timeline, ${of("cursor")} AS position,
        ${of("network")} AS network, ${of("content")} AS content, ${of("changed")} AS changed,
        ${of("level")} AS level, ${answeredBy("cursor")} AS answeredPosition,
        ${answeredBy("content")} AS answeredContent`;
    };

    const itemColumns = columnsOf("items");

    const touch = (timeline: TimelineId, sequence: number) =>
      sql`UPDATE timelines SET changed = ${sequence} WHERE id = ${timeline}`;

    // How many items of a level stand after a Read Marker, or at all without one, counting
    // no more than one past the cap, on `items_by_level`, so a long Timeline costs no more to
    // count than a short one. Strictly after, by `cursorsAfter`, so the largest instant has
    // nothing after it, and no instant after it is ever made.
    // A bot's are counted the same way on `items_by_bot`, apart from the others, which are
    // those on `items_by_level`.
    const counted = (timeline: TimelineId, level: Level, read: Instant | null, bots = false) => sql`
      (SELECT count(*) FROM (
        SELECT 1 FROM items WHERE timeline = ${timeline} AND level = ${level}
          AND bot = ${bots ? 1 : 0} AND ignored IS NULL
          ${read === null ? sql`` : sql`AND cursor > ${cursorsAfter(read)}`}
        LIMIT ${unreadCap + 1}
      ))
    `;

    // Counts a Timeline's unread again, from its Read Marker, or from its start without one.
    const recount = (timeline: TimelineId) =>
      Effect.gen(function* () {
        const rows = yield* sql`SELECT read FROM timelines WHERE id = ${timeline}`.pipe(
          Effect.flatMap(decodeRead)
        );

        const read = rows[0]?.read ?? null;

        yield* sql`
          UPDATE timelines SET ${sql.csv([
            ...levels.map(
              (level) =>
                sql`${sql(unreadColumn[unreadOf[level]])} = ${counted(timeline, level, read)}`
            ),
            sql`${sql(unreadColumn.botDirect)} = ${counted(timeline, "Direct", read, true)}`,
            sql`${sql(unreadColumn.botMessages)} = ${counted(timeline, "Message", read, true)}`,
          ])}
          WHERE id = ${timeline}
        `;
      });

    const deliver = (change: DeliveryChange) =>
      Effect.gen(function* () {
        const rows = yield* sql`
          SELECT id, timeline, cursor, message_id AS messageId, content FROM items
          WHERE network = ${change.network} AND intent = ${change.intent}
          ORDER BY timeline, cursor
        `.pipe(Effect.flatMap(decodeOurs));

        for (const row of rows) {
          const content = deliveredContent(row.content, change);

          if (content === undefined) {
            continue;
          }

          const text = yield* Schema.encodeEffect(ContentText)(content).pipe(
            Effect.mapError(failed("cannot encode an item"))
          );

          let messageId: MessageId | undefined = row.messageId;

          if (change._tag === "Confirmed" && change.messageId !== undefined) {
            const taken = yield* sql`
              SELECT 1 FROM items WHERE timeline = ${row.timeline} AND message_id = ${change.messageId}
            `;

            messageId = taken.length > 0 ? row.messageId : change.messageId;
          }

          yield* sql`
            UPDATE items SET content = ${text}, changed = ${change.sequence},
              message_id = ${textOrNull(messageId)}
            WHERE timeline = ${row.timeline} AND cursor = ${row.cursor}
          `;
          yield* touch(row.timeline, change.sequence);

          // The text the Ircd confirmed is what it is found by from now on.
          const was = searchableOf(row.content);
          const now = searchableOf(content);

          if (was !== undefined && now !== undefined && was.text !== now.text) {
            yield* sql`DELETE FROM search WHERE rowid = ${row.id}`;
            yield* sql`INSERT INTO search (rowid, text) VALUES (${row.id}, ${now.text})`;
          }
        }
      });

    const added = (
      change: Extract<Change, { readonly _tag: "Added" }>,
      content: string,
      searchable: Searchable | undefined,
      ignored: string | null
    ) =>
      Effect.gen(function* () {
        const answers = change.content._tag === "Message" ? change.content.answers : undefined;

        // The item it answers, as the Timeline holds it now, by `items_by_message_id`.
        const [answered] =
          answers === undefined
            ? []
            : yield* sql`
                SELECT content, level FROM items
                WHERE timeline = ${change.timeline} AND message_id = ${answers}
              `.pipe(Effect.flatMap(decodeAnswered));

        const level = answering(change, answered);
        const bot = botUnread(level, change.content);

        const [kept] = yield* sql`
          INSERT INTO items (timeline, cursor, network, step, message_id, intent, content, changed,
            level, sender, answers, ignored, bot)
          VALUES (${change.timeline}, ${cursorOf(change.position)}, ${change.network},
            ${change.position.sequence}, ${textOrNull(change.messageId)},
            ${textOrNull(change.intent)}, ${content}, ${change.sequence},
            ${textOrNull(level)}, ${textOrNull(searchable?.sender)}, ${textOrNull(answers)},
            ${ignored}, ${bot === undefined ? 0 : 1})
          ON CONFLICT DO NOTHING
          RETURNING id
        `.pipe(Effect.flatMap(decodeRows));

        if (kept === undefined) {
          return;
        }

        // A hidden Message is indexed too, so it is found once it is shown.
        if (searchable !== undefined) {
          yield* sql`INSERT INTO search (rowid, text) VALUES (${kept.id}, ${searchable.text})`;
        }

        // A hidden item changes nothing a read gives, so it touches and counts nothing.
        if (ignored !== null) {
          return;
        }

        yield* touch(change.timeline, change.sequence);

        // One more of its level, or of a bot's own, when it stands after the Read Marker, up to
        // one past the cap.
        if (level !== undefined) {
          const column = sql(unreadColumn[bot ?? unreadOf[level]]);

          yield* sql`
            UPDATE timelines SET ${column} = min(${column} + 1, ${unreadCap + 1})
            WHERE id = ${change.timeline} AND (read IS NULL OR read < ${change.position.at})
          `;
        }
      });

    // Takes the masks off each of the Network's hidden items, read by `items_hidden` alone.
    // One left with none is shown where it stood, changed now. Each Timeline it is shown in
    // is closed as of now when it was closed before, so what is shown again reopens nothing,
    // then touched, and counted again from its Read Marker.
    const unignore = (change: Extract<Change, { readonly _tag: "Unignored" }>) =>
      Effect.gen(function* () {
        const dropped = new Set(change.masks);

        const rows = yield* sql`
          SELECT id, ignored, timeline FROM items
          WHERE network = ${change.network} AND ignored IS NOT NULL
        `.pipe(Effect.flatMap(decodeHidden));

        const kept = rows.flatMap((row) => {
          const ignored = row.ignored.filter((mask) => !dropped.has(mask));

          return ignored.length < row.ignored.length ? [{ ...row, ignored }] : [];
        });

        const shown = [
          ...new Set(
            kept.flatMap(({ ignored, timeline }) => (ignored.length === 0 ? [timeline] : []))
          ),
        ].toSorted();

        for (const timeline of shown) {
          yield* sql`
            UPDATE timelines SET closed = ${change.sequence} WHERE id = ${timeline} AND ${isClosed}
          `;
        }

        for (const row of kept) {
          yield* row.ignored.length === 0
            ? sql`UPDATE items SET ignored = NULL, changed = ${change.sequence} WHERE id = ${row.id}`
            : Effect.flatMap(
                encodeIgnored(row.ignored),
                (ignored) => sql`UPDATE items SET ignored = ${ignored} WHERE id = ${row.id}`
              );
        }

        for (const timeline of shown) {
          yield* touch(timeline, change.sequence);
          yield* recount(timeline);
        }
      });

    const applyOne = (prepared: Prepared) =>
      Effect.gen(function* () {
        if (prepared._tag === "Added") {
          yield* added(prepared.change, prepared.content, prepared.searchable, prepared.ignored);

          return;
        }

        const { change } = prepared;

        switch (change._tag) {
          case "Described": {
            const { timeline } = change;

            // A Timeline described again keeps its Read Marker, its head, its counts, and
            // whether its Network was removed.
            yield* sql`
              INSERT INTO timelines (id, network, kind, name, key, changed, read,
                unread_highlights, unread_direct, unread_messages, unread_activity,
                unread_bot_direct, unread_bot_messages, removed, life)
              VALUES (${timeline.id}, ${timeline.network}, ${timeline.kind}, ${timeline.name},
                ${timeline.key}, ${change.sequence}, NULL, 0, 0, 0, 0, 0, 0, 0, ${timeline.life})
              ON CONFLICT (id) DO UPDATE SET network = excluded.network, kind = excluded.kind,
                name = excluded.name, key = excluded.key, changed = excluded.changed,
                life = excluded.life
            `;
            break;
          }

          case "HeadChanged": {
            yield* sql`
              UPDATE timelines SET head = ${change.sequence}, changed = ${change.sequence}
              WHERE id = ${change.timeline}
            `;
            break;
          }

          case "Closed": {
            yield* sql`
              UPDATE timelines SET closed = ${change.sequence}, changed = ${change.sequence}
              WHERE id = ${change.timeline}
            `;
            break;
          }

          case "ReadMarker": {
            // Only forward, whatever the change says, and counted again only when it moved.
            const moved = yield* sql`
              UPDATE timelines SET read = ${change.read}, changed = ${change.sequence}
              WHERE id = ${change.timeline} AND (read IS NULL OR read < ${change.read})
              RETURNING 1 AS moved
            `;

            if (moved.length > 0) {
              yield* recount(change.timeline);
            }

            break;
          }

          case "Confirmed":
          case "Unsent":
          case "Rejected": {
            yield* deliver(change);
            break;
          }

          case "Merged": {
            // The Timeline kept is closed only when both were, as of the later close, which
            // is worked out before any item moves.
            yield* sql`
              UPDATE timelines SET closed = CASE
                WHEN ${isClosed} AND (SELECT ${isClosed} FROM timelines WHERE id = ${change.from})
                THEN max(closed, (SELECT closed FROM timelines WHERE id = ${change.from}))
              END
              WHERE id = ${change.into}
            `;

            // Each item moves by the rule `Added` keeps: one whose position or message id
            // `into` already has is dropped. `from`'s items share neither among themselves.
            // An item moved keeps its row, so the search index still finds it, and one
            // dropped leaves the index with it.
            yield* sql`
              UPDATE OR IGNORE items SET timeline = ${change.into}, changed = ${change.sequence}
              WHERE timeline = ${change.from}
            `;

            const dropped = yield* sql`
              SELECT id FROM items WHERE timeline = ${change.from} AND sender IS NOT NULL
            `.pipe(Effect.flatMap(decodeRows));

            for (const { id } of dropped) {
              yield* sql`DELETE FROM search WHERE rowid = ${id}`;
            }

            yield* sql`DELETE FROM items WHERE timeline = ${change.from}`;
            yield* sql`DELETE FROM timelines WHERE id = ${change.from}`;
            yield* sql`
              UPDATE tombstones SET into_id = ${change.into}, changed = ${change.sequence}
              WHERE into_id = ${change.from}
            `;
            yield* sql`
              INSERT INTO tombstones (id, network, into_id, changed)
              VALUES (${change.from}, ${change.network}, ${change.into}, ${change.sequence})
              ON CONFLICT (id) DO UPDATE SET network = excluded.network,
                into_id = excluded.into_id, changed = excluded.changed
            `;
            yield* touch(change.into, change.sequence);
            yield* recount(change.into);
            break;
          }

          case "Removed": {
            yield* sql`
              INSERT INTO removals (network, keep, changed, life)
              VALUES (${change.network}, ${change.keep ? 1 : 0}, ${change.sequence}, ${change.life})
              ON CONFLICT (network) DO UPDATE SET keep = excluded.keep, changed = excluded.changed,
                life = excluded.life
            `;

            if (change.keep) {
              yield* sql`
                UPDATE timelines SET removed = 1, changed = ${change.sequence}
                WHERE network = ${change.network}
              `;
              break;
            }

            // Every id the Network had, merged ones too, is kept as dropped, and the rest
            // goes: its items, leaving the search index first, its Timelines, its
            // tombstones, and its Gaps.
            yield* sql`
              INSERT INTO dropped (id, network, changed, life)
              SELECT id, network, ${change.sequence}, ${change.life} FROM timelines
              WHERE network = ${change.network}
              UNION ALL
              SELECT id, network, ${change.sequence}, ${change.life} FROM tombstones
              WHERE network = ${change.network}
              ON CONFLICT (id) DO UPDATE SET changed = excluded.changed, life = excluded.life
            `;

            // In one statement, so a long history is never read out to be dropped.
            yield* sql`
              DELETE FROM search WHERE rowid IN (
                SELECT id FROM items WHERE network = ${change.network} AND sender IS NOT NULL
              )
            `;

            yield* sql`DELETE FROM items WHERE network = ${change.network}`;
            yield* sql`DELETE FROM timelines WHERE network = ${change.network}`;
            yield* sql`DELETE FROM tombstones WHERE network = ${change.network}`;
            yield* sql`DELETE FROM gaps WHERE network = ${change.network}`;
            break;
          }

          case "Unignored": {
            yield* unignore(change);
            break;
          }

          case "Gap": {
            yield* sql`
              INSERT INTO gaps (network, from_cursor, to_cursor, changed)
              VALUES (${change.network}, ${cursorOf(change.from)}, ${cursorOrNull(change.to)},
                ${change.sequence})
              ON CONFLICT (network, from_cursor) DO UPDATE SET to_cursor = excluded.to_cursor,
                changed = excluded.changed
            `;
            break;
          }

          default: {
            change satisfies never;
            break;
          }
        }
      });

    // The first sequence after one that changed anything: one seek of an index per table,
    // however much that sequence changed.
    const nextSequence = (since: number) =>
      sql<{ readonly next: number | null }>`
        SELECT min(next) AS next FROM (
          SELECT (SELECT changed FROM timelines WHERE changed > ${since} AND ${isListed}
            ORDER BY changed LIMIT 1) AS next
          UNION ALL SELECT min(changed) FROM items WHERE changed > ${since} AND ignored IS NULL
          UNION ALL SELECT min(changed) FROM tombstones WHERE changed > ${since}
          UNION ALL SELECT min(changed) FROM dropped WHERE changed > ${since}
          UNION ALL SELECT min(changed) FROM removals WHERE changed > ${since}
          UNION ALL SELECT min(changed) FROM gaps WHERE changed > ${since}
        )
      `.pipe(Effect.map((rows) => rows[0]?.next ?? undefined));

    // How many things a sequence changed, counting no more than `cap` in each table, so a
    // step that changed a great deal costs no more to count than one that fits.
    const countAt = (sequence: number, cap: number) =>
      sql<{ readonly count: number }>`
        SELECT
          (SELECT count(*) FROM (
            SELECT 1 FROM timelines WHERE changed = ${sequence} AND ${isListed} LIMIT ${cap}
          ))
          + (SELECT count(*) FROM (
            SELECT 1 FROM items WHERE changed = ${sequence} AND ignored IS NULL LIMIT ${cap}
          ))
          + (SELECT count(*) FROM (SELECT 1 FROM tombstones WHERE changed = ${sequence} LIMIT ${cap}))
          + (SELECT count(*) FROM (SELECT 1 FROM dropped WHERE changed = ${sequence} LIMIT ${cap}))
          + (SELECT count(*) FROM (SELECT 1 FROM removals WHERE changed = ${sequence} LIMIT ${cap}))
          + (SELECT count(*) FROM (SELECT 1 FROM gaps WHERE changed = ${sequence} LIMIT ${cap}))
          AS count
      `.pipe(Effect.map((rows) => rows[0]?.count ?? 0));

    const lastChanged = (since: number) =>
      sql<{ readonly last: number | null }>`
        SELECT max(last) AS last FROM (
          SELECT (SELECT changed FROM timelines WHERE changed > ${since} AND ${isListed}
            ORDER BY changed DESC LIMIT 1) AS last
          UNION ALL SELECT max(changed) FROM items WHERE changed > ${since} AND ignored IS NULL
          UNION ALL SELECT max(changed) FROM tombstones WHERE changed > ${since}
          UNION ALL SELECT max(changed) FROM dropped WHERE changed > ${since}
          UNION ALL SELECT max(changed) FROM removals WHERE changed > ${since}
          UNION ALL SELECT max(changed) FROM gaps WHERE changed > ${since}
        )
      `.pipe(Effect.map((rows) => rows[0]?.last ?? undefined));

    // Where a page ends: whole sequences while they come to at most `limit` things, or a
    // first one that alone is more, as overflowed. Each sequence takes one seek and one
    // capped count, and there are at most `limit + 1` of them.
    const pageEnd = (since: number, limit: number) =>
      Effect.gen(function* () {
        let through: number | undefined;
        let given = 0;
        let at = since;

        for (;;) {
          const next = yield* nextSequence(at);

          if (next === undefined) {
            return { overflowed: false, through };
          }

          const count = yield* countAt(next, limit - given + 1);

          if (given + count > limit) {
            return given === 0
              ? { overflowed: true, through: next }
              : { overflowed: false, through };
          }

          given += count;
          through = next;
          at = next;
        }
      });

    // The Timelines a step touched or merged, by id, or `undefined` when they are more than
    // `limit`. The items' Timelines are found one seek at a time, never by reading the items.
    const touchedAt = (sequence: number, limit: number) =>
      Effect.gen(function* () {
        const ids = new Set<TimelineId>();

        const listed = yield* sql`
          SELECT id FROM timelines WHERE changed = ${sequence} AND ${isListed}
          ORDER BY id LIMIT ${limit + 1}
        `.pipe(Effect.flatMap(decodeIds));

        const merged = yield* sql`
          SELECT id FROM tombstones WHERE changed = ${sequence} ORDER BY id LIMIT ${limit + 1}
        `.pipe(Effect.flatMap(decodeIds));

        const dropped = yield* sql`
          SELECT id FROM dropped WHERE changed = ${sequence} ORDER BY id LIMIT ${limit + 1}
        `.pipe(Effect.flatMap(decodeIds));

        // A removal names a Network, not a Timeline, so it says to read everything again.
        const removal = yield* sql`SELECT 1 FROM removals WHERE changed = ${sequence} LIMIT 1`;

        for (const { id } of [...listed, ...merged, ...dropped]) {
          ids.add(id);
        }

        let after = "";

        while (ids.size <= limit) {
          const [found] = yield* sql`
            SELECT timeline AS id FROM items
            WHERE changed = ${sequence} AND timeline > ${after} AND ignored IS NULL
            ORDER BY timeline LIMIT 1
          `.pipe(Effect.flatMap(decodeIds));

          if (found === undefined) {
            break;
          }

          ids.add(found.id);
          after = found.id;
        }

        return removal.length > 0 || ids.size > limit ? undefined : [...ids].toSorted();
      });

    const changedAfter = (after: number | undefined, limit: number | undefined) =>
      Effect.gen(function* () {
        const since = after ?? 0;
        const bounded = limit !== undefined && !Number.isNaN(limit);
        const size = bounded ? Math.max(0, Math.floor(limit)) : 0;

        const end = bounded
          ? yield* pageEnd(since, size)
          : { overflowed: false, through: yield* lastChanged(since) };

        const { through } = end;
        // An overflowed step gives none of what it changed.
        const upTo = end.overflowed ? since : (through ?? since);
        const more = through !== undefined && (yield* nextSequence(through)) !== undefined;

        const overflowed: Overflowed | undefined =
          end.overflowed && through !== undefined
            ? { sequence: through, timelines: yield* touchedAt(through, size) }
            : undefined;

        const timelines = yield* summaries(
          sql`WHERE changed > ${since} AND changed <= ${upTo} AND ${isListed}`,
          sql`ORDER BY changed, id`
        ).pipe(Effect.flatMap(decodeSummaries));

        const items = yield* sql`
          SELECT ${itemColumns} FROM items
          WHERE changed > ${since} AND changed <= ${upTo} AND ignored IS NULL
          ORDER BY changed, timeline, cursor
        `.pipe(Effect.flatMap(decodeItems));

        const merged = yield* sql`
          SELECT id, network, into_id AS "into", changed FROM tombstones
          WHERE changed > ${since} AND changed <= ${upTo}
          ORDER BY changed, id
        `.pipe(Effect.flatMap(decodeTombstones));

        const dropped = yield* sql`
          SELECT id, network, changed, life FROM dropped
          WHERE changed > ${since} AND changed <= ${upTo}
          ORDER BY changed, id
        `.pipe(Effect.flatMap(decodeDropped));

        const removals = yield* sql`
          SELECT network, keep, changed, life FROM removals
          WHERE changed > ${since} AND changed <= ${upTo}
          ORDER BY changed, network
        `.pipe(Effect.flatMap(decodeRemovals));

        // Network ids compare as BINARY text, which is UTF-8 bytes, so by code point.
        const gaps = yield* sql`
          SELECT network, from_cursor AS "from", to_cursor AS "to", changed FROM gaps
          WHERE changed > ${since} AND changed <= ${upTo}
          ORDER BY changed, network, from_cursor
        `.pipe(Effect.flatMap(decodeGaps));

        // With nothing more to give, everything through the last step folded has been.
        const folded = [(yield* foldedRow).through, after].filter((each) => each !== undefined);

        return {
          dropped,
          gaps,
          items,
          merged,
          more,
          overflowed,
          removals,
          through: more || folded.length === 0 ? through : Math.max(...folded),
          timelines,
        } satisfies Changed;
      });

    // Where the Gaps over a range begin, as a bound on the key. A Network's Gaps follow one
    // another, one at most beginning where the one before it ended, so of those that began
    // before `from`, only the last can still reach it: one seek finds it, and nothing older
    // is read. Every Gap that began at or after `from` is in. Without `from`, it is open.
    const startOf = (network: string, from: Position | undefined) =>
      Effect.gen(function* () {
        if (from === undefined) {
          return sql``;
        }

        const at = cursorOf(from);

        const [last] = yield* sql<{ readonly start: string; readonly end: string | null }>`
          SELECT from_cursor AS start, to_cursor AS "end" FROM gaps
          WHERE network = ${network} AND from_cursor < ${at}
          ORDER BY from_cursor DESC LIMIT 1
        `;

        return last !== undefined && (last.end === null || last.end >= at)
          ? sql`AND from_cursor >= ${last.start}`
          : sql`AND from_cursor >= ${at}`;
      });

    // One run of Gaps: those of the Network from `start` that began after `after` and at or
    // before `upTo` and the range's end, counted, with where the first began and the last
    // ended. Every condition is on the key, so it reads only the run. Counting walks the
    // run's Gaps in the index, and no running counts are kept to make it faster: the one
    // backoff paces reconnects up to 5 minutes apart, so even an Ircd that drops every
    // Session as it begins makes a few hundred Gaps a day.
    /** At a cursor, which Gaps a page keeps: those that began after it, or ended before it. */
    interface Cursor {
      readonly beganAfter?: Position | undefined;
      readonly endedBefore?: Position | undefined;
    }

    const run = (
      network: string,
      start: Fragment,
      to: Position | undefined,
      after: Position | undefined,
      upTo: Position | undefined,
      cursor: Cursor
    ) => {
      const where = sql`
        WHERE network = ${network} ${start}
          ${after === undefined ? sql`` : sql`AND from_cursor > ${cursorOf(after)}`}
          ${upTo === undefined ? sql`` : sql`AND from_cursor <= ${cursorOf(upTo)}`}
          ${to === undefined ? sql`` : sql`AND from_cursor <= ${cursorOf(to)}`}
          ${cursor.beganAfter === undefined ? sql`` : sql`AND from_cursor > ${cursorOf(cursor.beganAfter)}`}
          ${
            // A Gap that ended before the cursor began before it, which bounds the run on the
            // key, so it never reads the Gaps after the cursor. `to_cursor` decides ownership.
            cursor.endedBefore === undefined
              ? sql``
              : sql`AND from_cursor < ${cursorOf(cursor.endedBefore)} AND to_cursor IS NOT NULL AND to_cursor < ${cursorOf(cursor.endedBefore)}`
          }
      `;

      return sql`
        SELECT count(*) AS count, min(from_cursor) AS "from",
          (SELECT to_cursor FROM gaps ${where} ORDER BY from_cursor DESC LIMIT 1) AS "to"
        FROM gaps ${where}
      `.pipe(Effect.flatMap(decodeCollapsed));
    };

    // One statement for each run, at most one more than there are positions.
    const collapsedGaps = (
      network: string,
      range: {
        readonly from?: Position | undefined;
        readonly to?: Position | undefined;
        readonly at: readonly Position[];
        readonly beganAfter?: Position | undefined;
        readonly endedBefore?: Position | undefined;
      }
    ) =>
      Effect.flatMap(startOf(network, range.from), (start) =>
        // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach takes the iterable first; it has no thisArg.
        Effect.forEach([undefined, ...range.at], (after, index) =>
          run(network, start, range.to, after, range.at[index], range)
        )
      ).pipe(
        Effect.map((runs) =>
          runs.flatMap((rows): CollapsedGap[] => {
            const [row] = rows;

            return row === undefined || row.count === 0 || row.from === undefined
              ? []
              : [{ count: row.count, from: row.from, to: row.to }];
          })
        )
      );

    const bound = (each: Bound) => {
      switch (each._tag) {
        case "All": {
          return sql``;
        }

        case "Below": {
          return sql`AND cursor < ${each.cursor}`;
        }

        case "AtOrBelow": {
          return sql`AND cursor <= ${each.cursor}`;
        }

        case "Above": {
          return sql`AND cursor > ${each.cursor}`;
        }

        case "AtOrAbove": {
          return sql`AND cursor >= ${each.cursor}`;
        }

        default: {
          return each satisfies never;
        }
      }
    };

    const side = (name: string, timeline: TimelineId, each: Side) => sql`
      UNION ALL SELECT * FROM (
        SELECT ${name}, 0, ${itemColumns} FROM items
        WHERE timeline = ${timeline} AND ignored IS NULL ${bound(each.bound)}
        ORDER BY cursor ${each.descending ? sql`DESC` : sql`ASC`} LIMIT ${each.limit}
      )
    `;

    // A window of a Timeline is one statement, so it reads one state without a transaction.
    // Its first row says whether the Timeline exists, its Network, and whether any items lie
    // on the side it does not show. The rows after it are each side's items, nearest first.
    const windowRows = (timeline: TimelineId, plan: Plan) => {
      const other =
        plan._tag === "OneSide" && plan.other !== undefined
          ? sql`EXISTS (
              SELECT 1 FROM items WHERE timeline = ${timeline} AND ignored IS NULL ${bound(plan.other)}
            )`
          : sql`0`;

      const sides =
        plan._tag === "OneSide"
          ? side("shown", timeline, plan.shown)
          : sql`${side("before", timeline, plan.before)} ${side("from", timeline, plan.from)}`;

      return sql<WindowText>`
        SELECT 'head' AS side, ${other} AS beyond,
          (SELECT id FROM timelines WHERE id = ${timeline}) AS timeline,
          NULL AS position, (SELECT network FROM timelines WHERE id = ${timeline}) AS network,
          NULL AS content, NULL AS changed, NULL AS level, NULL AS answeredPosition,
          NULL AS answeredContent
        ${sides}
      `;
    };

    // The window of a Timeline, or none when no Timeline has the id.
    const windowOn = (timeline: TimelineId, anchor: Anchor, size: number) =>
      Effect.gen(function* () {
        const plan = planOf(anchor, size);
        const rows = yield* windowRows(timeline, plan);

        const head = yield* Effect.suspend(() =>
          decodeHead(rows.find((row) => row.side === "head"))
        ).pipe(Effect.mapError(failed("cannot decode a window")));

        if (head.timeline === null || head.network === null) {
          return Option.none();
        }

        const on = (name: string) => decodeItems(rows.filter((row) => row.side === name));

        const read =
          plan._tag === "OneSide"
            ? oneSide(plan.anchor, size, yield* on("shown"), head.beyond === 1)
            : bothSides(size, yield* on("before"), yield* on("from"));

        return Option.some({ network: head.network, timeline: head.timeline, ...read });
      });

    // A merged id reads the Timeline its tombstone names, in one transaction with finding it.
    const window = (timeline: TimelineId, anchor: Anchor, limit: number) =>
      Effect.gen(function* () {
        const size = Math.max(0, Math.floor(limit));
        const found = yield* query("a window", windowOn(timeline, anchor, size));

        if (Option.isSome(found)) {
          return found;
        }

        return yield* reading(
          "a merged Timeline's window",
          Effect.gen(function* () {
            const into =
              yield* sql`SELECT into_id AS "into" FROM tombstones WHERE id = ${timeline}`;

            const merged = yield* Effect.suspend(() => decodeInto(into[0] ?? { into: null })).pipe(
              Effect.mapError(failed("cannot decode a tombstone"))
            );

            return merged.into === null
              ? Option.none()
              : yield* windowOn(merged.into, anchor, size);
          })
        );
      });

    // A page of a range of a Timeline, or the one a merged id went to, in one transaction
    // with finding it: one seek on `items_shown` to where the range or the page before
    // ended, and a walk of the page alone.
    const range = (timeline: TimelineId, each: Range) =>
      reading(
        "a range of a Timeline",
        Effect.gen(function* () {
          const into = yield* sql`SELECT into_id AS "into" FROM tombstones WHERE id = ${timeline}`;

          const merged = yield* Effect.suspend(() => decodeInto(into[0] ?? { into: null })).pipe(
            Effect.mapError(failed("cannot decode a tombstone"))
          );

          const [found] = yield* sql`
            SELECT id AS timeline, network FROM timelines WHERE id = ${merged.into ?? timeline}
          `.pipe(Effect.flatMap(decodeNamed));

          if (found === undefined) {
            return Option.none();
          }

          const { after, since, until } = each;
          const from = since === undefined ? undefined : cursorsFrom(since);
          const past = after === undefined ? undefined : cursorOf(after);

          // Only the tighter lower bound is given, so a page read after another seeks to
          // where it left off rather than to `since` and past every page before.
          const afterWins = past !== undefined && (from === undefined || past >= from);
          const fromBound = from === undefined ? sql`` : sql`AND cursor >= ${from}`;
          const lower = afterWins ? sql`AND cursor > ${past}` : fromBound;

          const items = yield* sql`
            SELECT ${itemColumns} FROM items
            WHERE timeline = ${found.timeline} AND ignored IS NULL
              ${lower}
              ${until === undefined ? sql`` : sql`AND cursor < ${cursorsFrom(until)}`}
            ORDER BY cursor LIMIT ${Math.max(0, Math.floor(each.limit))}
          `.pipe(Effect.flatMap(decodeItems));

          return Option.some({ items, network: found.network, timeline: found.timeline });
        })
      );

    // One Timeline, or the one a merged id went to, in one transaction with finding it.
    const timeline = (id: TimelineId) =>
      reading(
        "a Timeline",
        Effect.gen(function* () {
          const into = yield* sql`SELECT into_id AS "into" FROM tombstones WHERE id = ${id}`;

          const merged = yield* Effect.suspend(() => decodeInto(into[0] ?? { into: null })).pipe(
            Effect.mapError(failed("cannot decode a tombstone"))
          );

          const found = yield* summaries(sql`WHERE id = ${merged.into ?? id}`, sql``).pipe(
            Effect.flatMap(decodeSummaries)
          );

          return Option.fromUndefinedOr(found[0]);
        })
      );

    // The search index finds every Message whose text holds the phrase, which is the one
    // walk a search makes, and each is found in `items` by its row. They are ordered newest
    // first, and only the page is kept as they are, so a search costs one step for each
    // Message that holds the phrase, and never reads any other. CROSS JOIN keeps the index
    // first, so a filter never turns it into a walk of a Timeline's items. With 100,000
    // Messages that hold the phrase it measured 60 to 75 ms, and 2 ms where one holds it,
    // so no ranks or ordered copies are kept: a page of a search is a read the Owner asks
    // for, not one made on every change.
    const search = (each: Search) => {
      const { after, since, until } = each;

      // What each reply answers is found for the page alone, once it is kept.
      return sql`
        SELECT ${columnsOf("page")} FROM (
        SELECT items.* FROM search CROSS JOIN items ON items.id = search.rowid
        WHERE search MATCH ${phraseOf(foldForSearch(each.text))} AND items.ignored IS NULL
          ${each.network === undefined ? sql`` : sql`AND items.network = ${each.network}`}
          ${
            each.timeline === undefined
              ? sql``
              : sql`AND items.timeline = coalesce(
                  (SELECT into_id FROM tombstones WHERE id = ${each.timeline}), ${each.timeline})`
          }
          ${each.from === undefined ? sql`` : sql`AND items.sender = ${foldSenderForSearch(each.from)}`}
          ${since === undefined ? sql`` : sql`AND items.cursor >= ${cursorsFrom(since)}`}
          ${until === undefined ? sql`` : sql`AND items.cursor < ${cursorsFrom(until)}`}
          ${
            after === undefined
              ? sql``
              : sql`AND (items.cursor, items.timeline) < (${cursorOf(after.position)}, ${after.timeline})`
          }
        ORDER BY items.cursor DESC, items.timeline DESC
        LIMIT ${Math.max(0, Math.floor(each.limit))}
        ) AS page
        ORDER BY page.cursor DESC, page.timeline DESC
      `.pipe(Effect.flatMap(decodeItems));
    };

    return {
      // Once begun, an apply runs to its end, encoding included, and an interruption waits
      // for it. A failure rolls the transaction back, so nothing of it is kept.
      apply: (applied: Applied) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            const prepared = yield* prepare(applied.changes);
            const directory = yield* encodeDirectory(applied.directory);

            yield* sql
              .withTransaction(
                Effect.gen(function* () {
                  const rows = yield* sql<{
                    readonly through: number | null;
                  }>`SELECT through FROM folded WHERE only = 1`;

                  const through = rows[0]?.through ?? undefined;

                  if (through !== undefined && applied.through <= through) {
                    return;
                  }

                  for (const each of prepared) {
                    yield* applyOne(each);
                  }

                  yield* sql`
                    UPDATE folded SET through = ${applied.through}, directory = ${directory}
                    WHERE only = 1
                  `;
                })
              )
              .pipe(
                Effect.catchTag("SqlError", (error) => Effect.fail(failed("cannot apply")(error)))
              );
          })
        ),
      changedAfter: (after, limit) => reading("what changed", changedAfter(after, limit)),
      collapsedGaps: (network, range) => reading("the Gaps", collapsedGaps(network, range)),
      // One transaction holds the one connection, so no apply runs until the reads end.
      consistent: (reads) =>
        reading(
          "reads together",
          Effect.all({ folded: foldedRow, value: reads }).pipe(
            Effect.map(({ folded, value }) => ({
              through: folded.through,
              value,
              version: folded.version,
            }))
          )
        ),
      directory: query(
        "the directory",
        sql`SELECT directory FROM folded WHERE only = 1`.pipe(Effect.flatMap(decodeDirectory))
      ).pipe(
        Effect.flatMap(([row]) =>
          row === undefined
            ? Effect.fail(new TimelineStoreFailed({ reason: "it holds no directory" }))
            : Effect.succeed(row.directory)
        )
      ),
      folded: foldedRow.pipe(Effect.map(({ through, version }): Folded => ({ through, version }))),
      gaps: (network, range) =>
        reading(
          "the Gaps",
          Effect.flatMap(
            startOf(network, range.from),
            (start) => sql`
              SELECT network, from_cursor AS "from", to_cursor AS "to", changed FROM gaps
              WHERE network = ${network} ${start}
                ${range.to === undefined ? sql`` : sql`AND from_cursor <= ${cursorOf(range.to)}`}
              ORDER BY from_cursor
            `
          ).pipe(Effect.flatMap(decodeGaps))
        ),
      // In the order `items_by_step` keeps, from just after the item `after` names.
      locate: (network, sequence, page = {}) =>
        query(
          "a step's items",
          sql`
          SELECT ${itemColumns} FROM items
          WHERE network = ${network} AND step = ${sequence} AND ignored IS NULL
            ${
              page.after === undefined
                ? sql``
                : sql`AND (cursor, timeline) > (${cursorOf(page.after.position)}, ${page.after.timeline})`
            }
          ORDER BY cursor, timeline
          ${page.limit === undefined ? sql`` : sql`LIMIT ${Math.max(0, Math.floor(page.limit))}`}
        `
        ).pipe(Effect.flatMap(decodeItems)),
      range,
      reset: (version) =>
        Effect.uninterruptible(
          sql.withTransaction(
            Effect.gen(function* () {
              for (const table of [
                "items",
                "timelines",
                "tombstones",
                "dropped",
                "removals",
                "gaps",
              ]) {
                yield* sql.unsafe(`DELETE FROM ${table}`);
              }

              yield* sql`INSERT INTO search (search) VALUES ('delete-all')`;

              yield* sql`
                UPDATE folded SET version = ${version}, through = NULL,
                  directory = ${emptyDirectoryText}
                WHERE only = 1
              `;
            })
          )
        ).pipe(Effect.mapError(failed("cannot reset"))),
      search: (each) => query("a search", search(each)),
      timeline,
      timelines: (network, page = {}) =>
        query(
          "the Timelines",
          summaries(
            page.after === undefined
              ? sql`WHERE network = ${network} AND ${isListed}`
              : sql`WHERE network = ${network} AND id > ${page.after} AND ${isListed}`,
            page.limit === undefined
              ? sql`ORDER BY id`
              : sql`ORDER BY id LIMIT ${Math.max(0, Math.floor(page.limit))}`
          )
        ).pipe(Effect.flatMap(decodeSummaries)),
      window,
    } satisfies TimelineStoreService;
  });

/**
 * The Timeline store port, in a SQLite file.
 * @param filename - The path of the database file.
 * @returns A Layer providing the store, which makes a file it cannot use again.
 */
export const layerSqliteTimelineStore = (filename: string) =>
  Layer.effect(TimelineStore)(makeSqliteTimelineStore(filename));
