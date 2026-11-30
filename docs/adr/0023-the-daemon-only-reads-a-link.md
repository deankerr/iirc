# The Daemon only reads a link

The Daemon's whole part in a Preview is one question a Frontend asks it: read this link. It answers with what it read, which is a page's words and the address of its image, the kind of media the response is, the first lines of a plain text, or nothing, and every answer but nothing carries the address the read ended at after redirects. The answer is not a Preview; the Frontend builds one from it. When the read ended at another address than it was asked, the Frontend runs the link rules once more on that address, and a rule that matches takes over, so a shortened link is shown as the site it reaches. It never asks the Daemon a second time for one link. We kept this one read because a page's tags cannot be read from a browser on another origin, and a script or agent Frontend wants a page's title without fetching the page itself.

A read is bounded in time, size and redirects, and in how many run at once. It refuses a link whose name resolves to a private, loopback or other special address, and the check sits in the base client every redirect passes through, which then connects to the very address it checked, under the link's own name for the `Host` and TLS. A check above it would see only the first hop, and a name resolved twice could answer differently the second time.

Answers are kept in a bounded map in memory, with an expiry chosen from the answer, so a link that yielded nothing is read again sooner, and a browser is told to keep them as long. A restart forgets them. A Preview can always be worked out again, so a durable cache would guard nothing the Owner made.

## Consequences

- The Daemon asks as itself, under an honest user agent that names iirc and says it is a bot. One private exception remains: Reddit is asked with a link-preview crawler's agent, which still names iirc, and its block page counts as nothing. Any other site's accommodation is a link rule, such as reading a Tumblr post at Tumblr's main host.
- The Daemon reads nothing when a Message arrives. It may later without changing what a Frontend sees.
- A link read from the Daemon's address can be refused where the browser would not be. A site that refuses it shows no Preview unless a rule reads it from the browser instead.
