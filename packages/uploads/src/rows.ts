/**
 * The Uploads' rows, in the package's own SQLite database: one row an Upload, holding
 * nothing that is worked out from the settings in force.
 *
 * @packageDocumentation
 */
import { Instant } from "@iirc/client";
import { Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { SafeName, UploadId } from "./contract.ts";
import type { UploadKind, UploadSort } from "./contract.ts";
import { knownKinds } from "./kind.ts";

/** One Upload as its row holds it. */
export interface Row {
  readonly hasThumbnail: boolean;
  readonly id: UploadId;
  readonly name: SafeName;
  readonly size: number;
  readonly type: string;
  readonly uploadedAt: Instant;
}

// The columns as SQLite gives them back, a boolean as 0 or 1.
const Stored = Schema.Struct({
  has_thumbnail: Schema.BooleanFromBit,
  id: UploadId,
  name: SafeName,
  size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  type: Schema.String,
  uploaded_at: Instant,
});

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Stored));

const rowOf = (stored: typeof Stored.Type): Row => ({
  hasThumbnail: stored.has_thumbnail,
  id: stored.id,
  name: stored.name,
  size: stored.size,
  type: stored.type,
  uploadedAt: stored.uploaded_at,
});

const decoded = (rows: readonly unknown[]) =>
  decodeRows(rows).pipe(Effect.map((all) => all.map(rowOf)));

/** The value a sort orders by, of the row a page ends on. */
export type SortKey = number | SafeName;

/** Where a page begins: just after the row with this id and this value of the sort's key. */
export interface After {
  readonly id: UploadId;
  readonly key: SortKey;
}

/** Which rows a page holds, and in what order. */
interface Selection {
  /** Text the name holds, whatever its case. */
  readonly search: string | undefined;
  readonly kind: UploadKind | undefined;
  readonly sort: UploadSort;
  readonly limit: number;
  readonly after: After | undefined;
}

/** How many Uploads there are, and the bytes they take. */
interface Usage {
  readonly count: number;
  readonly bytes: number;
}

/** The value of a row each sort orders by, which a cursor carries. */
export const sortKeys: Readonly<Record<UploadSort, (row: Row) => SortKey>> = {
  largest: (row) => row.size,
  name: (row) => row.name,
  newest: (row) => row.uploadedAt,
  oldest: (row) => row.uploadedAt,
};

// The types each kind holds. A type no Kind knows is a `file`, as `kindOfType` reads it.
const typesOf = (wanted: UploadKind) =>
  knownKinds.filter((known) => known.kind === wanted).map((known) => known.type);

const namedTypes = knownKinds.filter((known) => known.kind !== "file").map((known) => known.type);

/**
 * Text as a search compares it: composed, as a safe name is, and in lower case, which
 * `toLowerCase` does the same in every locale. Its one mapping that depends on what
 * follows is a final sigma, so `ς` is read as `σ`, and `ΟΣ` is found in `ΟΣΑ`.
 * @param text - The text.
 * @returns It folded.
 */
const folded = (text: string) => text.normalize("NFC").toLowerCase().replaceAll("ς", "σ");

/** What the rows can be asked. A row that will not decode, or a failed read, is a defect. */
interface Rows {
  readonly insert: (row: Row) => Effect.Effect<void, SqlError>;
  readonly find: (id: UploadId) => Effect.Effect<Option.Option<Row>>;
  /** Up to `limit` rows the selection holds, in its order, after `after` when given. */
  readonly page: (selection: Selection) => Effect.Effect<readonly Row[]>;
  /** Gives a row a new name, answering it, or none when no row has the id. */
  readonly rename: (id: UploadId, name: SafeName) => Effect.Effect<Option.Option<Row>, SqlError>;
  readonly remove: (id: UploadId) => Effect.Effect<void, SqlError>;
  /**
   * Up to `limit` of the rows uploaded at or before `at`, the oldest first, after `after`
   * when given.
   */
  readonly uploadedBy: (
    at: Instant,
    limit: number,
    after: Row | undefined
  ) => Effect.Effect<readonly Row[]>;
  /** When the oldest row uploaded after `at` was uploaded, or none when there is none. */
  readonly firstAfter: (at: Instant) => Effect.Effect<Option.Option<Instant>>;
  readonly usage: Effect.Effect<Usage>;
}

const Totals = Schema.Struct({
  bytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

const Oldest = Schema.Struct({ uploaded_at: Schema.NullOr(Instant) });

/**
 * The rows, their table made if it is not there.
 * @returns The rows, over the `SqlClient` in context.
 */
export const makeRows = Effect.gen(function* () {
  const sql = yield* SqlClient;

  // Pages are read newest first by default, and an id breaks a tie between two of the same
  // instant. Every other order reads the whole table, which is the Owner's own files.
  yield* sql`
    CREATE TABLE IF NOT EXISTS uploads (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      size INTEGER NOT NULL,
      uploaded_at INTEGER NOT NULL,
      has_thumbnail INTEGER NOT NULL
    ) STRICT
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS uploads_by_time ON uploads (uploaded_at, id)`;

  // Each sort as the column it orders by and its direction. A name is ordered whatever its
  // ASCII case, and the cursor's comparison uses the same collation as the order.
  const orders = {
    largest: { column: sql.literal("size"), descending: true },
    name: { column: sql.literal("name COLLATE NOCASE"), descending: false },
    newest: { column: sql.literal("uploaded_at"), descending: true },
    oldest: { column: sql.literal("uploaded_at"), descending: false },
  } as const;

  const kindClause = (wanted: UploadKind) =>
    wanted === "file"
      ? sql`type NOT IN ${sql.in(namedTypes)}`
      : sql`type IN ${sql.in(typesOf(wanted))}`;

  const rows: Rows = {
    find: (id) =>
      sql`SELECT * FROM uploads WHERE id = ${id}`.pipe(
        Effect.flatMap(decoded),
        Effect.map((found) => Option.fromNullishOr(found[0])),
        Effect.orDie
      ),

    firstAfter: (at) =>
      sql`SELECT min(uploaded_at) AS uploaded_at FROM uploads WHERE uploaded_at > ${at}`.pipe(
        Effect.flatMap((found) => Schema.decodeUnknownEffect(Oldest)(found[0])),
        Effect.map(({ uploaded_at }) => Option.fromNullishOr(uploaded_at)),
        Effect.orDie
      ),

    insert: (row) =>
      sql`INSERT INTO uploads ${sql.insert({
        has_thumbnail: row.hasThumbnail ? 1 : 0,
        id: row.id,
        name: row.name,
        size: row.size,
        type: row.type,
        uploaded_at: row.uploadedAt,
      })}`.pipe(Effect.asVoid),

    page: ({ after, kind, limit, search, sort }) => {
      const { column, descending } = orders[sort];
      const direction = sql.literal(descending ? "DESC" : "ASC");
      const beyond = sql.literal(descending ? "<" : ">");

      const wanted = search === undefined || search === "" ? undefined : folded(search);

      const where = sql.and([
        ...(kind === undefined ? [] : [kindClause(kind)]),
        ...(after === undefined
          ? []
          : [sql`(${column}, id) ${beyond} (${after.key}, ${after.id})`]),
      ]);

      // SQLite folds the case of ASCII only, so a search reads the rows the rest selects, in
      // order, and keeps those whose name holds it whatever its case. Uploads are the Owner's
      // own files, so this is a scan of a small table.
      if (wanted !== undefined) {
        return sql`
          SELECT * FROM uploads WHERE ${where} ORDER BY ${column} ${direction}, id ${direction}
        `.pipe(
          Effect.flatMap(decoded),
          Effect.map((found) =>
            found.filter((row) => folded(row.name).includes(wanted)).slice(0, limit)
          ),
          Effect.orDie
        );
      }

      return sql`
        SELECT * FROM uploads WHERE ${where}
        ORDER BY ${column} ${direction}, id ${direction} LIMIT ${limit}
      `.pipe(Effect.flatMap(decoded), Effect.orDie);
    },

    remove: (id) => sql`DELETE FROM uploads WHERE id = ${id}`.pipe(Effect.asVoid),

    rename: (id, name) =>
      sql`UPDATE uploads SET name = ${name} WHERE id = ${id} RETURNING *`.pipe(
        Effect.flatMap((found) => Effect.orDie(decoded(found))),
        Effect.map((found) => Option.fromNullishOr(found[0]))
      ),

    uploadedBy: (at, limit, after) =>
      (after === undefined
        ? sql`
            SELECT * FROM uploads WHERE uploaded_at <= ${at}
            ORDER BY uploaded_at, id LIMIT ${limit}
          `
        : sql`
            SELECT * FROM uploads
            WHERE uploaded_at <= ${at} AND (uploaded_at, id) > (${after.uploadedAt}, ${after.id})
            ORDER BY uploaded_at, id LIMIT ${limit}
          `
      ).pipe(Effect.flatMap(decoded), Effect.orDie),

    usage: sql`SELECT count(*) AS count, coalesce(sum(size), 0) AS bytes FROM uploads`.pipe(
      Effect.flatMap((found) => Schema.decodeUnknownEffect(Totals)(found[0])),
      Effect.orDie
    ),
  };

  return rows;
});
