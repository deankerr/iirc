import { describe, expect, it } from "vitest";

/**
 * Telling a service: Self tells it as a Session begins, and joins its Channels once the
 * Ircd says Self is logged in by `900`, or once the Configuration's bound runs out. When
 * the service asks, Self tells it again, once for each nick Self takes. Whether it worked
 * is never read from a `NOTICE`.
 */
import { CredentialName } from "../../protocol/line.ts";
import { client } from "../core.ts";
import { configured, floorIsupport, joined, play, registered } from "../testing/index.ts";

const lines = (...rows: readonly string[]): string => rows.map((row) => `${row}\n`).join("");

const service = configured({
  channels: [{ name: "#iirc" }, { key: CredentialName.make("chankey"), name: "#secret" }],
  identify: {
    _tag: "Service",
    account: "acct",
    password: CredentialName.make("pw"),
    service: "NickServ",
    wait: 5,
  },
});

const opened = lines(
  "!! configure",
  "-> dial irc.test:6697 tls",
  "== opened",
  ">> CAP LS 302",
  ">> NICK iirc",
  ">> USER iirc 0 * iirc",
  "<< :irc.test 421 * CAP :Unknown command"
);

// `001`, and the service told at once, before any Channel.
const welcomed = lines(
  "<< :irc.test 001 iirc :Welcome",
  "?? session-began iirc",
  ">> {Identify credential=pw account=acct service=NickServ}"
);

const joins = lines(">> {JoinWithKey credential=chankey channel=#secret}", ">> JOIN #iirc");

const loggedIn = lines("<< :irc.test 900 iirc iirc!iirc@iirc.test acct :You are now logged in");

// The service asking Self to identify, as classic services word it.
const asked = (nick: string) =>
  `<< :NickServ!s@services. NOTICE ${nick} :This nickname is owned by someone else.  Please choose another.  (If this is your nickname, type /msg NickServ IDENTIFY password.)`;

const tellsAgain = ">> {Identify credential=pw account=acct service=NickServ}";

// The Owner changes Self's nick, and the Ircd says it changed.
const renamed = (from: string, to: string) =>
  lines(`!! nick ${to}`, `>> NICK ${to}`, `<< :${from}!~iirc@iirc.test NICK :${to}`);

describe("a service login", () => {
  it("tells the service after 001 and joins only when 900 says Self is logged in, knowing Self's account", () => {
    const played = play(client, {
      configuration: service,
      transcript: [
        opened,
        welcomed,
        lines(
          "<< :irc.test 002 iirc :Your host is irc.test",
          "<< :irc.test 005 iirc CHANTYPES=# :are supported by this server",
          "+2s"
        ),
        loggedIn,
        joins,
      ],
    });

    expect(client.known(played.state).self?.account).toMatchObject({
      _tag: "Known",
      from: "ircd",
      value: "acct",
    });
  });

  it("joins nothing for a MODE that gives Self +r, which may mean restricted, until the bound", () => {
    play(client, {
      configuration: service,
      transcript: [
        opened,
        welcomed,
        lines(
          "<< :irc.test MODE iirc :+r",
          "<< :NickServ!s@services. MODE iirc :+r",
          "<< :irc.test MODE iirc :+R",
          "+4s"
        ),
        lines("+1s"),
        joins,
      ],
    });

    expect.assertions(0);
  });

  it("joins nothing for a NOTICE from the service, whatever it says, until the bound", () => {
    play(client, {
      configuration: service,
      transcript: [
        opened,
        welcomed,
        lines(
          "<< :NickServ!s@services. NOTICE iirc :You are now identified for acct.",
          "<< :NickServ!s@services. NOTICE iirc :Password accepted - you are now recognized.",
          "+4s"
        ),
        lines("+1s"),
        joins,
      ],
    });

    expect.assertions(0);
  });

  it("tells the service the password alone when the login names no account, and waits as with one", () => {
    play(client, {
      configuration: configured({
        channels: service.channels,
        identify: {
          _tag: "Service",
          password: CredentialName.make("pw"),
          service: "NickServ",
          wait: 5,
        },
      }),
      transcript: [
        opened,
        lines(
          "<< :irc.test 001 iirc :Welcome",
          "?? session-began iirc",
          ">> {Identify credential=pw service=NickServ}",
          "+4s"
        ),
        lines("+1s"),
        joins,
      ],
    });

    expect.assertions(0);
  });

  it("joins at once when the Credential cannot be filled", () => {
    play(client, {
      configuration: service,
      transcript: [opened, welcomed, lines("== unfilled Missing"), joins],
    });

    expect.assertions(0);
  });

  it("joins at once when a Configured stops telling the service", () => {
    play(client, {
      configuration: service,
      transcript: [opened, welcomed, lines("!! configure identify=none"), joins],
    });

    expect.assertions(0);
  });

  it("holds a Channel the Owner adds while it waits, and joins it with the rest", () => {
    play(client, {
      configuration: service,
      transcript: [
        opened,
        welcomed,
        lines("!! configure +#more", "+1s"),
        loggedIn,
        lines(">> {JoinWithKey credential=chankey channel=#secret}", ">> JOIN #iirc,#more"),
      ],
    });

    expect.assertions(0);
  });

  it("joins at once, after telling the service, when the bound is 0", () => {
    const now = configured({
      channels: [{ name: "#iirc" }],
      identify: {
        _tag: "Service",
        account: "acct",
        password: CredentialName.make("pw"),
        service: "NickServ",
        wait: 0,
      },
    });

    play(client, {
      configuration: now,
      transcript: [opened, welcomed, lines(">> JOIN #iirc")],
    });

    expect.assertions(0);
  });

  it("tells the service again in a new Session after a reconnect", () => {
    play(client, {
      configuration: service,
      transcript: [
        opened,
        welcomed,
        loggedIn,
        joins,
        lines("== closed Reset", "?? session-ended Closed Reset", "..."),
        lines("!! retry", "-> dial irc.test:6697 tls", "== opened", ">> CAP LS 302"),
        lines(">> NICK iirc", ">> USER iirc 0 * iirc", "<< :irc.test 421 * CAP :Unknown command"),
        welcomed,
        lines("+5s"),
        joins,
      ],
    });

    expect.assertions(0);
  });

  it("asks for no echo-message, which would echo the Credential back to be journaled", () => {
    play(client, {
      configuration: service,
      transcript: [
        registered(service, {
          offered: ["echo-message", "multi-prefix"],
          requested: ["multi-prefix"],
        }),
        joins,
      ],
    });

    expect.assertions(0);
  });

  it("tells nothing, answers no request, and joins at once, when echo-message is on at 001 since the login was configured while registering", () => {
    const none = configured({
      channels: [{ name: "#iirc" }],
    });

    const played = play(client, {
      configuration: none,
      transcript: [
        lines(
          "!! configure",
          "-> dial irc.test:6697 tls",
          "== opened",
          ">> CAP LS 302",
          ">> NICK iirc",
          ">> USER iirc 0 * iirc",
          "<< :irc.test CAP * LS :echo-message labeled-response batch",
          ">> CAP REQ :batch echo-message labeled-response",
          "<< :irc.test CAP * ACK :batch echo-message labeled-response",
          ">> CAP END",
          "!! configure identify=NickServ,acct,pw,5",
          "<< :irc.test 001 iirc :Welcome",
          "?? session-began iirc",
          ">> JOIN #iirc",
          asked("iirc")
        ),
      ],
    });

    // The next Session declines echo-message, so it tells the service.
    play(client, {
      configuration: none,
      transcript: [
        played.transcript,
        lines(
          "== closed Reset",
          "...",
          "!! retry",
          "-> dial irc.test:6697 tls",
          "== opened",
          ">> CAP LS 302",
          ">> NICK iirc",
          ">> USER iirc 0 * iirc",
          "<< :irc.test CAP * LS :echo-message labeled-response batch",
          ">> CAP REQ batch",
          "<< :irc.test CAP * ACK :batch",
          ">> CAP END",
          "<< :irc.test 001 iirc :Welcome",
          "?? session-began iirc",
          ">> {Identify credential=pw account=acct service=NickServ}"
        ),
      ],
    });

    expect.assertions(0);
  });

  it("tells nothing while a CAP REQ for echo-message is unanswered at 001", () => {
    const none = configured({ channels: [{ name: "#iirc" }] });

    play(client, {
      configuration: none,
      transcript: [
        lines(
          "!! configure",
          "-> dial irc.test:6697 tls",
          "== opened",
          ">> CAP LS 302",
          ">> NICK iirc",
          ">> USER iirc 0 * iirc",
          "<< :irc.test CAP * LS :echo-message labeled-response batch",
          ">> CAP REQ :batch echo-message labeled-response",
          "!! configure identify=NickServ,acct,pw,5",
          "<< :irc.test 001 iirc :Welcome",
          "?? session-began iirc",
          ">> JOIN #iirc"
        ),
      ],
    });

    expect.assertions(0);
  });

  it("keeps matching an echo to its Message when the login is configured while echo-message is on", () => {
    const none = configured();

    const played = play(client, {
      configuration: none,
      transcript: [
        registered(none, { offered: ["batch", "echo-message", "labeled-response"] }),
        joined(none, "#iirc", ["peer"]),
        lines(
          "!! configure identify=NickServ,acct,pw,5",
          "!! say #iirc :hello",
          "?? message Privmsg iirc #iirc at=ours:t+0s in=channel:#iirc ours=i1 echo :hello",
          ">> @label=l1 PRIVMSG #iirc hello",
          "<< @label=l1 :iirc!u@h PRIVMSG #iirc :hello",
          "?? confirmed i1 :hello"
        ),
      ],
    });

    const said = played.steps.flatMap((step) =>
      step.news.filter((news) => news._tag === "Message")
    );

    expect(said).toHaveLength(1);
  });

  it("answers no request that crosses its telling as the Session begins", () => {
    play(client, {
      configuration: service,
      transcript: [opened, welcomed, lines(asked("iirc")), loggedIn, joins],
    });

    expect.assertions(0);
  });

  it("answers a request for each nick Self takes, whoever changed it, even back to one it told", () => {
    play(client, {
      configuration: service,
      transcript: [
        opened,
        welcomed,
        loggedIn,
        joins,
        renamed("iirc", "other"),
        lines(asked("other"), tellsAgain),
        // An unregistered nick, which the service never asks about.
        renamed("other", "spare"),
        renamed("spare", "iirc"),
        lines(asked("iirc"), tellsAgain),
        lines("<< :iirc!~iirc@iirc.test NICK :Guest1", asked("Guest1"), tellsAgain),
      ],
    });

    expect.assertions(0);
  });

  it("answers no reply from the service once it has answered, though one names IDENTIFY", () => {
    play(client, {
      configuration: service,
      transcript: [
        opened,
        welcomed,
        loggedIn,
        joins,
        renamed("iirc", "other"),
        lines(
          asked("other"),
          tellsAgain,
          "<< :NickServ!s@services. NOTICE other :Syntax: IDENTIFY password",
          "<< :NickServ!s@services. NOTICE other :Type /msg NickServ HELP IDENTIFY for more information.",
          asked("other")
        ),
        renamed("other", "iirc"),
      ],
    });

    expect.assertions(0);
  });

  it("answers only a NOTICE from the service to Self that names IDENTIFY", () => {
    const atServer = configured({
      identify: {
        _tag: "Service",
        account: "acct",
        password: CredentialName.make("pw"),
        service: "NickServ@services.",
        wait: 5,
      },
    });

    play(client, {
      configuration: atServer,
      transcript: [
        registered(atServer),
        renamed("iirc", "other"),
        lines(
          "<< :peer!u@h NOTICE other :type /msg NickServ IDENTIFY password",
          "<< :NickServ!s@services. PRIVMSG other :type /msg NickServ IDENTIFY password",
          "<< :NickServ!s@services. NOTICE #iirc :type /msg NickServ IDENTIFY password",
          "<< :NickServ!s@services. NOTICE other :You have 60 seconds to identify to your nickname.",
          "<< :nickserv!s@services. NOTICE other :type /msg NickServ \u000304IDENTIFY\u0003 password",
          ">> {Identify credential=pw account=acct service=NickServ@services.}"
        ),
      ],
    });

    expect.assertions(0);
  });

  it("tells nothing as the Session begins when SASL logged Self in, and still answers a request", () => {
    const both = configured({
      identify: service.identify,
      login: {
        _tag: "Sasl",
        account: "acct",
        mechanism: "plain",
        password: CredentialName.make("sasl"),
        required: false,
      },
    });

    play(client, {
      configuration: both,
      transcript: [
        registered(both, { offered: ["sasl=PLAIN"], requested: ["sasl"] }),
        lines("!! configure +#iirc", ">> JOIN #iirc", asked("iirc"), tellsAgain),
      ],
    });

    expect.assertions(0);
  });

  it("answers a request after settling for a fallback nick and taking the first one back", () => {
    const fallback = configured({
      identify: {
        _tag: "Service",
        password: CredentialName.make("pw"),
        service: "NickServ",
        wait: 0,
      },
      nicks: ["iirc", "other"],
    });

    play(client, {
      configuration: fallback,
      transcript: [
        lines(
          "!! configure",
          "-> dial irc.test:6697 tls",
          "== opened",
          ">> CAP LS 302",
          ">> NICK iirc",
          ">> USER iirc 0 * iirc",
          "<< :irc.test 421 * CAP :Unknown command",
          "<< :irc.test 433 * iirc :Nickname is already in use",
          ">> NICK other",
          "<< :irc.test 001 other :Welcome other",
          "?? session-began other",
          ">> {Identify credential=pw service=NickServ}",
          "<< :NickServ!s@services. NOTICE other :Your nickname isn't registered.",
          `<< :irc.test 005 other ${floorIsupport.join(" ")} :are supported by this server`
        ),
        joined(fallback, "#iirc", ["iirc"], { nick: "other" }),
        lines(
          "<< :iirc!u@h QUIT :Ping timeout: 181 seconds",
          ">> NICK iirc",
          "<< :other!~iirc@iirc.test NICK :iirc",
          asked("iirc"),
          ">> {Identify credential=pw service=NickServ}"
        ),
      ],
    });

    expect.assertions(0);
  });

  it("answers no NOTICE without a source, though the Ircd's name is the service's", () => {
    const named = configured({ identify: service.identify });

    play(client, {
      configuration: named,
      transcript: [
        registered(named, { server: "NickServ" }),
        renamed("iirc", "other"),
        lines("<< NOTICE other :type /msg NickServ IDENTIFY password", asked("other"), tellsAgain),
      ],
    });

    expect.assertions(0);
  });
});
