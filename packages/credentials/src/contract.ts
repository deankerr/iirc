/**
 * Credentials on the wire: how one is addressed, what a Frontend may read of them, the
 * error it is answered with, and the API group. A value goes in and never comes out. Safe
 * for a browser: it holds Schemas and nothing that runs.
 *
 * @packageDocumentation
 */
import { ScopeName } from "@iirc/module-data/contract";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

/** A Credential's name within its scope, such as `storage.s3.secretAccessKey`. */
export const CredentialName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u, {
    message: "must be 1 to 128 letters, digits, `.`, `_`, or `-`, starting with a letter or digit",
  })
).annotate({ identifier: "CredentialName" });

/** The decoded form of {@link CredentialName}. */
export type CredentialName = typeof CredentialName.Type;

/** A Credential's value, `Redacted` from the moment it is decoded, and never sent back. */
export const CredentialValue = Schema.Struct({
  value: Schema.RedactedFromValue(Schema.String.check(Schema.isNonEmpty())),
});

/** What a scope's module says of one Credential it uses. */
export const AdvertisedCredential = Schema.Struct({ description: Schema.String });

/** The decoded form of {@link AdvertisedCredential}. */
export type AdvertisedCredential = typeof AdvertisedCredential.Type;

/**
 * One scope's Credentials: every name its module uses, and every name held, in order. A
 * name may be held that nobody uses, and used that is not held.
 */
export const ScopeCredentials = Schema.Struct({
  advertised: Schema.Record(Schema.String, AdvertisedCredential),
  held: Schema.Array(Schema.String),
});

/** Every scope that holds or uses a Credential, by its name. Names, and never a value. */
export const CredentialsListing = Schema.Record(Schema.String, ScopeCredentials);

/** The decoded form of {@link CredentialsListing}. */
export type CredentialsListing = typeof CredentialsListing.Type;

/** The Credentials could not be read or written, so nothing changed. */
export class CredentialsUnavailable extends Schema.TaggedError<
  CredentialsUnavailable,
  { readonly brand: unique symbol }
>()("CredentialsUnavailable", { reason: Schema.String }, { httpApiStatus: 503 }) {}

const AddressPath = { name: CredentialName, scope: ScopeName };

/**
 * Credentials, by scope and name: a value goes in, and only names come out. The group names
 * no middleware, so the API that adds it decides who may ask.
 */
export class CredentialsGroup extends HttpApiGroup.make("credentials").add(
  HttpApiEndpoint.get("list", "/credentials", { success: CredentialsListing }),
  HttpApiEndpoint.put("set", "/credentials/:scope/:name", {
    error: CredentialsUnavailable,
    params: AddressPath,
    payload: CredentialValue,
    success: HttpApiSchema.NoContent,
  }),
  HttpApiEndpoint.delete("forget", "/credentials/:scope/:name", {
    error: CredentialsUnavailable,
    params: AddressPath,
    success: HttpApiSchema.NoContent,
  })
) {}
