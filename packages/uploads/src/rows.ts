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

/** Where a page of the newest first begins: just after this row. */
export interface After {
  readonly uploadedAt: Instant;
  readonly id: UploadId;
}

/** What the rows can be asked. A row that will not decode, or a failed read, is a defect. */
interface Rows {
  readonly insert: (row: Row) => Effect.Effect<void, SqlError>;
  readonly find: (id: UploadId) => Effect.Effect<Option.Option<Row>>;
  /** Up to `limit` rows, newest first, after `after` when given. */
  readonly newest: (limit: number, after: Option.Option<After>) => Effect.Effect<readonly Row[]>;
}

/**
 * The rows, their table made if it is not there.
 * @returns The rows, over the `SqlClient` in context.
 */
export const makeRows = Effect.gen(function* () {
  const sql = yield* SqlClient;

  // Pages are read newest first, and an id breaks a tie between two of the same instant.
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

  const rows: Rows = {
    find: (id) =>
      sql`SELECT * FROM uploads WHERE id = ${id}`.pipe(
        Effect.flatMap(decoded),
        Effect.map((found) => Option.fromNullishOr(found[0])),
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

    newest: (limit, after) =>
      Option.match(after, {
        onNone: () => sql`SELECT * FROM uploads ORDER BY uploaded_at DESC, id DESC LIMIT ${limit}`,
        onSome: ({ id, uploadedAt }) =>
          sql`
            SELECT * FROM uploads WHERE (uploaded_at, id) < (${uploadedAt}, ${id})
            ORDER BY uploaded_at DESC, id DESC LIMIT ${limit}
          `,
      }).pipe(Effect.flatMap(decoded), Effect.orDie),
  };

  return rows;
});
