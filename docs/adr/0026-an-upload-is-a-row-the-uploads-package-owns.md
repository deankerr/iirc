# An Upload is a row the uploads package owns, and its bytes are kept by its id

Supersedes [ADR 0016](0016-uploads-are-changes-and-their-bytes-are-kept-outside.md).

Everything about Uploads lives in one package, `@iirc/uploads`, which the Daemon composes and does not reach into. The package keeps each Upload as a row in a small database of its own, and its bytes in an upload store, a directory by default or a bucket, under the Upload's id. Renaming an Upload changes its row, and deleting one removes the row and the bytes. The Journal holds nothing about an Upload. The package's contract entry holds the Schemas, the errors and the API group, which `@iirc/api` adds to the Daemon's API, so each is defined once. The Daemon tells the package its settings through a port, so the package depends on neither the options nor the Vault.

ADR 0016 recorded an Upload as Changes because that was how everything was kept. The Journal earns its cost where the past must be replayed: a Client is rebuilt from it, and can be read at any sequence. Nothing replays an Upload. It is a file being hosted, as an attachment is on any chat platform, and the question asked of it is only what exists now. Modelling it as events bought a fold, records that outlive their bytes, marks for bytes found missing, and a stream to keep each Frontend's copy in step, and none of it answered a question the Owner asks. Content addressing bought deduplication, and cost a hash pass over every file and a count of who holds which bytes, for an Owner who rarely uploads the same file twice.

The Daemon held all of this beside everything else it does. A feature that owns its storage, its contract and its service can be read, tested and replaced in one place, and the Daemon is left to compose.

## Consequences

- The Journal is no longer the whole truth of a deployment. A backup needs the uploads database and the upload store as well, and the Journal cannot rebuild either.
- An Upload has no history. A deleted one is gone, and nothing can say when it was renamed or what it was called before.
- The same bytes uploaded twice are kept twice.
- Options stay journaled Changes, as [ADR 0015](0015-the-journal-holds-changes-that-belong-to-no-network.md) and [ADR 0013](0013-configuration-is-an-option-tree.md) decide. Only what the options configure moved out.
- Upload Changes already in a Journal are passed over when it is replayed.
- What the package does to a file is seen in its spans and its log, not kept on the Upload.
