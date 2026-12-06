/**
 * Telling a service such as NickServ Self's password, which is apart from any SASL login.
 * Self tells it as a Session begins, unless a SASL login already logged Self in, and
 * again whenever the service asks while Self has not told it since its nick last changed.
 * Its Channels wait, after the first telling, until the Ircd says Self is logged in, or
 * until the Configuration's bound runs out. The wait is the Session's `identifying`, and
 * its timer is derived from it.
 *
 * The request is a `NOTICE` from the service to Self whose text asks for `IDENTIFY`, as
 * services have long worded it. The rule against deciding from text is about an Ircd's
 * text for people, and a service is not an Ircd. The service asks unprompted: as a
 * Session begins, crossing the first telling, when Self takes a nick, and when services
 * come back after being down. One telling per nick answers it, so a reply from the
 * service that names `IDENTIFY`, such as its syntax, starts no loop. Whether a telling
 * worked is never tracked: if the service refuses the password, nothing more can be done.
 *
 * Only the protocol's structure ends the wait early: a `900`, or an `ACCOUNT` for Self that
 * names an account, each of which says Self's account.
 * No user mode counts, since none means "logged in" across the protocol: RFC 2812 gives
 * `r` as "restricted", which an Ircd may set as a Session begins, and a release cannot be
 * taken back. The bound covers an Ircd that says nothing.
 *
 * The Credential is never told while `echo-message` is on or asked for on the Connection,
 * since the Ircd would echo it back, and the echo is reported as a Message. Telling a
 * service declines `echo-message` from the next Connection, but one configured while
 * registering finds it already on: that Session joins at once without telling the
 * service, and a request is still not answered.
 *
 * @packageDocumentation
 */
import { stripFormatting } from "../helpers/formatting.ts";
import type { Source } from "../protocol/line.ts";
import { sendOwnStart } from "./acts.ts";
import { joinWanted } from "./channels.ts";
import type { Identify } from "./configuration.ts";
import { CapName, Instant } from "./ids.ts";
import { isSelf } from "./meaning.ts";
import type { Activity, News, Unrouted } from "./news.ts";
import type { Run } from "./run.ts";
import { folder, sendSecret, updateOpen } from "./run.ts";
import { negotiated, openOf, sessionOf } from "./views.ts";
import { isUser } from "./where.ts";

const echoMessage = "echo-message";

// A request from a service names the command to send it, in capitals, as Anope's and
// Atheme's do, and is matched with its formatting stripped, so a colour code before it
// hides nothing. A reply that only mentions identifying, in lowercase, is not one.
const request = /\bIDENTIFY\b/u;

type Told = Extract<Identify, { readonly _tag: "Service" }>;

// Whether the Ircd may echo what is said now: `echo-message` is on, or a change to it
// is still to be answered, which the Ircd may yet refuse.
const mayEcho = (run: Run): boolean => {
  const caps = openOf(run.state)?.caps;
  const pending = caps !== undefined && "requested" in caps ? caps.requested : new Set<string>();

  return (
    negotiated(caps).enabled.has(CapName.make(echoMessage)) ||
    pending.has(echoMessage) ||
    pending.has(`-${echoMessage}`)
  );
};

const toldOf = (run: Run): Told | undefined => {
  const identify = run.state.configuration?.identify;

  return identify?._tag === "Service" ? identify : undefined;
};

// Sets or ends the wait.
const waitUntil = (run: Run, until: Instant | undefined): void => {
  updateOpen(run, (open) =>
    open.presence._tag === "Session" && open.presence.identifying !== until
      ? { ...open, presence: { ...open.presence, identifying: until } }
      : open
  );
};

// Tells the service, unless the Ircd may echo it: then nothing is told, and a later
// request is still answered.
const tell = (run: Run, told: Told): boolean => {
  if (mayEcho(run)) {
    return false;
  }

  const { account, password: credential, service } = told;

  sendSecret(
    run,
    account === undefined
      ? { _tag: "Identify", credential, service }
      : { _tag: "Identify", account, credential, service }
  );
  updateOpen(run, (open) =>
    open.presence._tag === "Session"
      ? { ...open, presence: { ...open.presence, toldService: true } }
      : open
  );

  return true;
};

/**
 * A Session began: tell the service, and hold the Channels for the Configuration's bound.
 * With a bound of 0, they do not wait. A SASL login that already logged Self in leaves
 * nothing to tell until the service asks, and nothing to wait for. While the Ircd may
 * echo, nothing is told and nothing waits.
 * @param run - The step, just after the Session began.
 */
export const identify = (run: Run): void => {
  const told = toldOf(run);
  const account = sessionOf(run.state)?.account;

  // A `903` says SASL logged Self in, even with no `900` to name the account.
  const loggedIn =
    (account?._tag === "Known" && account.value !== null) || openOf(run.state)?.loggedIn === true;

  if (told === undefined || loggedIn || !tell(run, told)) {
    return;
  }

  waitUntil(run, told.wait === 0 ? undefined : Instant.make(run.at + told.wait * 1000));
};

/**
 * A Message arrived: when it is the service asking Self to identify, live, and Self has
 * not told it since its nick last changed, tell it. Only a Line whose source is the
 * service's nick counts, never one with no source, which is shown as the Ircd's.
 * @param run - The step.
 * @param message - The Message.
 * @param source - The source of its Line, or `undefined` when it has none.
 */
export const askedToIdentify = (
  run: Run,
  message: Unrouted<Extract<News, { readonly _tag: "Message" }>>,
  source: Source | undefined
): void => {
  const told = toldOf(run);
  const session = sessionOf(run.state);

  if (told === undefined || session === undefined || session.toldService || !message.live) {
    return;
  }

  const fold = folder(run.state);
  // A service told as `NickServ@services.` speaks as `NickServ`.
  const [nick = told.service] = told.service.split("@");

  if (
    message.kind === "Notice" &&
    source !== undefined &&
    isUser(run, source) &&
    fold(source.nick) === fold(nick) &&
    isSelf(run, message.target) &&
    request.test(stripFormatting(message.text))
  ) {
    tell(run, told);
  }
};

/**
 * The Channels need wait no longer: the Ircd said Self is logged in, the bound ran out,
 * or the Credential could not be filled, so there is nothing to wait for. Sends the
 * Owner's own start to the Session and joins them, if they were waiting.
 * @param run - The step.
 */
export const identified = (run: Run): void => {
  if (sessionOf(run.state)?.identifying === undefined) {
    return;
  }

  waitUntil(run, undefined);
  sendOwnStart(run);
  joinWanted(run);
};

/**
 * A User's account changed, live: when it is Self logging in, as a `900` says, the
 * Channels need wait no longer. The account is not compared with the one told, since a
 * service may spell it differently.
 * @param run - The step.
 * @param activity - The change.
 */
export const accountChanged = (
  run: Run,
  activity: Extract<Activity, { readonly _tag: "AccountChanged" }>
): void => {
  if (activity.account !== null && isSelf(run, activity.nick)) {
    identified(run);
  }
};

/**
 * A Configuration that tells no service: nothing is waited on, and the Owner's own start
 * to the Session, held for the telling, is sent. The caller joins.
 * @param run - The step.
 */
export const noLongerIdentifying = (run: Run): void => {
  if (toldOf(run) === undefined && sessionOf(run.state)?.identifying !== undefined) {
    waitUntil(run, undefined);
    sendOwnStart(run);
  }
};
