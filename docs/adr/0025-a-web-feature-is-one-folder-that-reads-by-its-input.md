# A web feature is one folder, and reads what it shows by its input

Supersedes [ADR 0010](0010-the-web-frontend-is-a-pure-core-under-react.md) for new slices.

A feature of the web frontend is one folder in `apps/web` that holds its state, its logic, its views and its tests. What a feature shows from the Daemon or a site is a read, cached by its input for as long as the page is open: a Preview is the read of its link, kept in an atom family keyed by that link. Nothing is copied into a store and kept in step with a stream. State that belongs to the page alone, such as which Previews the Owner collapsed, is an atom in the same folder. Effect's standard library does the work wherever it has the piece, as it does in the Daemon. A decision another Frontend could make the same way, such as the link rules, goes in a pure package of its own, tested as a table. Nothing new goes into `@iirc/frontend`, and what is there moves out one slice at a time.

ADR 0010 put the frontend's state in a pure core of reducers, under the rules the Client keeps. Those rules exist because the Journal must rebuild the Client and replay it at any past sequence. A Frontend has no Journal to rebuild from: what it holds is a copy of what the Daemon or a site already knows. Held as plain data in reducers, each copy had to be kept in step by hand, through a stream and a reducer per feature. That is the syncing `VISION.md` warns against, and it put a feature's logic in a package away from the views that used it. Previews were the first slice built this way. The Daemon path, cache and reducer they replaced were removed, and what took their place is smaller, appears sooner, and can be followed in one folder.

## Consequences

- ADR 0010's choice of React under `@effect/atom-react` stands, as do its consequences for building and serving the frontend. Only its pure core is superseded.
- A feature's tests stand in for the Daemon and the sites it reads, rather than replaying a reducer. A pure package keeps a row per branch of its decision.
- What a Frontend shows is no longer plain data that a different view layer could take over unchanged. A feature is written against Effect's atoms and React, and moving off either would rewrite the feature, not only its views.
