# The Journal holds bytes

A Line Entry stores the bytes that crossed the Connection, and everything else, including parsed Lines, Messages, and Channel state, is derived from them. A parsed or decoded form would be simpler to query, but it freezes today's parser and encoding guesses into history. Keeping bytes means a parser fix also repairs old history, and any derived table can be deleted and rebuilt.

## Consequences

Every read of history pays for a fold or a derived table, so derived tables are part of the design and not an optimisation. The runtime's text decoders are part of the parser, so upgrading Bun may change how old bytes read, as a parser fix does. Redaction is the only exception to keeping bytes exactly. Line order and durability must be settled before anything acts on a Line, so an append comes first, always. Effect's `EventLog` is not used, because it can give neither one gapless sequence for the whole Journal nor the bytes themselves.
