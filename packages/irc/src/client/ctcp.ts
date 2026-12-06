/**
 * CTCP requests and replies, other than `ACTION`, which is a Message, and `DCC`, which is
 * dropped. A request is a CTCP in a `PRIVMSG`, and a reply one in a `NOTICE`. Each is
 * Activity, and Self answers none. Nothing is decided from the arguments, which are only
 * ever shown, but for a reply to a `PING` the Owner sent, whose token tells its round trip.
 *
 * @packageDocumentation
 */
import { parseCtcp } from "../protocol/ctcp.ts";
import { parseSource } from "../protocol/line.ts";
import type { Arrival } from "./feature.ts";
import { isSelf, namingNow, serverName } from "./meaning.ts";
import { parseNick, parseTargets } from "./names.ts";
import type { Ctcp, Named, Where } from "./news.ts";
import type { Run } from "./run.ts";
import { folder, updateOpen } from "./run.ts";
import { openOf } from "./views.ts";
import { byPartner, isUser, named } from "./where.ts";

/**
 * The Channels a CTCP was sent to, once each, by the naming rules now.
 * @param run - The step.
 * @param target - The Target parameter, as said.
 * @returns Each Channel, by its key.
 */
const channelsIn = (run: Run, target: string): readonly Named[] => {
  const channels = new Map<string, Named>();

  for (const each of parseTargets(namingNow(run), target)) {
    if (each._tag === "Channel") {
      const channel = named(run, each.name);

      channels.set(channel.key, channel);
    }
  }

  return [...channels.values()];
};

const network: Where = { _tag: "Network" };

/**
 * Where a CTCP belongs: each Channel it was sent to, and otherwise the Network's own
 * Timeline, and the sender's Direct Messages too when they already exist. A request or a
 * reply is no reason to start a Direct Message Timeline, and is worth showing where Self
 * and the User talk.
 * @param run - The step.
 * @param ctcp - The CTCP.
 * @param fromUser - Whether a User sent it.
 * @returns The Timelines.
 */
const ctcpWhere = (run: Run, ctcp: Ctcp, fromUser: boolean): readonly Where[] => {
  const channels = channelsIn(run, ctcp.target);

  if (channels.length > 0) {
    return channels.map((channel) => ({ _tag: "Channel", ...channel }));
  }

  return fromUser && parseNick(namingNow(run), ctcp.nick) !== undefined
    ? byPartner(run, ctcp.nick)
    : [network];
};

/**
 * Forgets the `PING`s sent to a User who quit, so whoever takes their nick next cannot
 * answer for them, even with a token the Owner chose.
 * @param run - The step.
 * @param nick - Who quit.
 */
export const forgetPings = (run: Run, nick: string): void => {
  const fold = folder(run.state);

  updateOpen(run, (open) => ({
    ...open,
    pings: open.pings.filter((ping) => fold(ping.nick) !== fold(nick)),
  }));
};

/**
 * How long a reply to one of the Owner's `PING`s took: from the instant its request was
 * sent to this step's, both as the driver stamped them, in milliseconds. Only a live
 * reply to Self from the User the `PING` went to, by the casemapping now, with its token,
 * tells one, and only once, since the `PING` is forgotten as it does.
 * @param run - The step.
 * @param ctcp - The reply.
 * @returns The round trip, or `null` for a reply to no `PING` Self remembers.
 */
const roundTripOf = (run: Run, ctcp: Ctcp): number | null => {
  const pings = openOf(run.state)?.pings ?? [];
  const fold = folder(run.state);

  const index =
    ctcp.command === "PING" && isSelf(run, ctcp.target)
      ? pings.findIndex((ping) => ping.token === ctcp.args && fold(ping.nick) === fold(ctcp.nick))
      : -1;

  const ping = pings[index];

  if (ping === undefined) {
    return null;
  }

  updateOpen(run, (open) => ({ ...open, pings: open.pings.filter((_each, at) => at !== index) }));

  // The driver's clock is the wall clock, which may have been set back between the two.
  return Math.max(0, run.at - ping.at);
};

/**
 * Reads a CTCP request or reply from a `PRIVMSG` or `NOTICE`, and reports it. `ACTION` is
 * a Message, read elsewhere, and `DCC` is dropped. One Self sent, such as the echo of a
 * request, is not reported.
 * @param run - The step.
 * @param arrival - The Line, as ingress refined it.
 */
export const heardCtcp = (run: Run, arrival: Arrival): void => {
  const { line } = arrival;
  const [target, text] = line.params;
  const request = line.command === "PRIVMSG";

  if ((!request && line.command !== "NOTICE") || target === undefined || text === undefined) {
    return;
  }

  const read = parseCtcp(text);

  if (read._tag !== "Other") {
    return;
  }

  const source = line.source === undefined ? undefined : parseSource(line.source);
  const fromUser = isUser(run, source);
  const nick = source?.nick ?? serverName(run);

  if (fromUser && isSelf(run, nick)) {
    return;
  }

  const ctcp: Ctcp = { args: read.args, command: read.command, nick, target };
  const where = ctcpWhere(run, ctcp, fromUser);

  run.news.push({
    _tag: "Activity",
    activity: request
      ? { _tag: "CtcpRequest", ...ctcp }
      : {
          _tag: "CtcpReply",
          ...ctcp,
          roundTrip: arrival.live && fromUser ? roundTripOf(run, ctcp) : null,
        },
    at: arrival.time,
    id: arrival.id,
    live: arrival.live,
    where,
  });
};
