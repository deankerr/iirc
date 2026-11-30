# A Preview is worked out from its link, in the browser

A Preview is a function of its link, and a Frontend works it out when it shows the Message that carries the link. A pure table of link rules says, from the address alone, what to do: show a Preview at once, read one JSON answer from the site and map it to a Preview, or ask the Daemon to read the link, perhaps at another address. A link no rule matches is asked of the Daemon as it is. The browser loads a Preview's images, video and sound straight from their hosts.

This replaced a Daemon that fetched every link, stored every image in the Store, proxied every video and sound, and told each Frontend about it through a stream that each Frontend kept in step by hand. That was slow to appear and hard to keep working. A hosting provider's address is refused by more sites each year, where the Owner's browser on a home connection is refused far less often. Most links in Messages are media whose address names it, so most Previews need no request at all. And the defences it carried, such as pacing, a Store with eviction and a press before a Direct Message was fetched, guarded a feature whose worst case is a missing Preview.

## Consequences

- Nothing about a Preview is journaled, stored, synced or streamed. A Frontend keeps what it worked out by link, and a Daemon or a page that restarts works it out again. Nothing a Preview needs is in the Store, so Previews need no bucket.
- A link's host sees the browser's address when its Preview loads, though not the page it was shown on, since media is requested with no referrer. This is why Previews are off until the Owner turns them on, on each device and for each conversation.
- Each site's accommodation is one rule, with the reason for it beside it, and the rules name the hosts they read from and frame. The page's content security policy is built from those names, so the page connects to and frames no other host, and a mistake in a rule cannot widen either. Images and media load from any `https` host, so media at an `http` address shows nothing.
- An X post is read from FxEmbed's JSON, since X answers nothing about a post to anyone not signed in. FxEmbed learns each X post shown and the browser's address. We accept that for X alone, where nothing else answers with the post, and the dependence is one rule, to swap or drop.
- Only YouTube plays in place. A page that names a player on another site, such as Vimeo or SoundCloud, shows as its words and image. A player is framed only from a host a rule names, and only once pressed.
- A Frontend other than the web app can import the rules and work out the same Previews.
