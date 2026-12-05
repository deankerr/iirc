/**
 * Module data on the wire: how a value is addressed, the errors a Frontend is answered
 * with, and the API group. Safe for a browser: it holds Schemas and nothing that runs.
 *
 * @packageDocumentation
 */
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

/**
 * A scope's name, such as `uploads`: whose data it is. It holds no `/`, so a scope and a key
 * joined by one are told apart again.
 */
export const ScopeName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/u, {
    message:
      "must be 1 to 64 lowercase letters, digits, `.`, `_`, or `-`, starting with a letter or digit",
  })
).annotate({ identifier: "ScopeName" });

/** The decoded form of {@link ScopeName}. */
export type ScopeName = typeof ScopeName.Type;

/** A key within a scope, such as `storage.s3.bucket`. */
export const DataKey = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u, {
    message: "must be 1 to 128 letters, digits, `.`, `_`, or `-`, starting with a letter or digit",
  })
).annotate({ identifier: "DataKey" });

/** The decoded form of {@link DataKey}. */
export type DataKey = typeof DataKey.Type;

/** What one scope holds: each key that is set, and its value. */
export const ScopeData = Schema.Record(Schema.String, Schema.Json);

/** The decoded form of {@link ScopeData}. */
export type ScopeData = typeof ScopeData.Type;

/** What every scope holds, by its name. A scope with nothing set is absent. */
export const AllData = Schema.Record(Schema.String, ScopeData);

/** The decoded form of {@link AllData}. */
export type AllData = typeof AllData.Type;

/** What a scope's module says of one key it reads. */
export const AdvertisedKey = Schema.Struct({
  /** What the key starts as, where it starts as anything. */
  default: Schema.OptionFromOptionalKey(Schema.Json),
  description: Schema.OptionFromOptionalKey(Schema.String),
  /** The JSON Schema document of the key's value. */
  schema: Schema.Json,
});

/** The decoded form of {@link AdvertisedKey}. */
export type AdvertisedKey = typeof AdvertisedKey.Type;

/** Each advertised scope, by its name: every key its module reads, by its name. */
export const Advertised = Schema.Record(Schema.String, Schema.Record(Schema.String, AdvertisedKey));

/** The decoded form of {@link Advertised}. */
export type Advertised = typeof Advertised.Type;

/**
 * A value was refused by the Schema its scope's module advertised for its key, and nothing
 * was stored. `issue` is the Schema's own account of why.
 */
export class ValueRefused extends Schema.TaggedError<
  ValueRefused,
  { readonly brand: unique symbol }
>()(
  "ValueRefused",
  { issue: Schema.String, key: DataKey, scope: ScopeName },
  { httpApiStatus: 422 }
) {}

/** The store could not be written, so nothing changed. */
export class DataUnavailable extends Schema.TaggedError<
  DataUnavailable,
  { readonly brand: unique symbol }
>()("DataUnavailable", { reason: Schema.String }, { httpApiStatus: 503 }) {}

const AddressPath = { key: DataKey, scope: ScopeName };

/**
 * Module data: read whole or by scope, set or unset one key at a time, and each advertised
 * scope's Schema. The group names no middleware, so the API that adds it decides who may
 * ask.
 */
export class ModuleDataGroup extends HttpApiGroup.make("data").add(
  HttpApiEndpoint.get("all", "/data", { success: AllData }),
  HttpApiEndpoint.get("schemas", "/schemas", { success: Advertised }),
  HttpApiEndpoint.get("scope", "/data/:scope", {
    params: { scope: ScopeName },
    success: ScopeData,
  }),
  HttpApiEndpoint.put("set", "/data/:scope/:key", {
    error: [ValueRefused, DataUnavailable],
    params: AddressPath,
    payload: Schema.Json,
    success: HttpApiSchema.NoContent,
  }),
  HttpApiEndpoint.delete("unset", "/data/:scope/:key", {
    error: DataUnavailable,
    params: AddressPath,
    success: HttpApiSchema.NoContent,
  })
) {}
