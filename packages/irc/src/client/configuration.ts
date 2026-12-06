import { Schema } from "effect";

import {
  away,
  CredentialName,
  FallbackEncoding,
  IdentifyWord,
  isRejected,
  OperName,
  ServiceTarget,
} from "../protocol/line.ts";
import { FeatureName } from "./ids.ts";
import { quoted } from "./quoted.ts";

/** One Ircd to reach a Network through. */
export const IrcdAddress = Schema.Struct({
  host: Schema.String.check(Schema.isNonEmpty()),
  port: Schema.Int.check(Schema.isBetween({ maximum: 65_535, minimum: 1 })),
  tls: Schema.Boolean,
}).annotate({ identifier: "IrcdAddress" });

/** The decoded form of {@link IrcdAddress}. */
export type IrcdAddress = typeof IrcdAddress.Type;

/** The most seconds Channels wait on a service login. */
const maxServiceWait = 60;

/**
 * Which SASL mechanism a login with a password uses: `auto` chooses `SCRAM-SHA-256` where
 * the Ircd lists it and `PLAIN` otherwise, and the others pin one. A `scram-sha-256` login
 * never sends the password, and one that fails never falls back to `plain`.
 */
export const SaslMechanism = Schema.Literals(["auto", "plain", "scram-sha-256"]);

/** The decoded form of {@link SaslMechanism}. */
export type SaslMechanism = typeof SaslMechanism.Type;

/**
 * How Self logs in to an account with SASL before registration ends: not at all, with a
 * password, or with SASL EXTERNAL by the client certificate `tls` names. `required` is
 * whether a failed login ends the Connection rather than going on without it. Telling a
 * service is {@link Identify}.
 */
export const Login = Schema.TaggedUnion({
  External: { required: Schema.Boolean },
  None: {},
  Sasl: {
    account: Schema.String,
    mechanism: SaslMechanism,
    password: CredentialName,
    required: Schema.Boolean,
  },
});

/** The decoded form of {@link Login}. */
export type Login = typeof Login.Type;

/**
 * Whether a login is a SASL login, of either kind, that a failed exchange must not go on
 * without.
 * @param login - The login, if there is a Configuration yet.
 * @returns Whether it is a SASL login that is required.
 */
export const saslRequired = (login: Login | undefined): boolean =>
  (login?._tag === "Sasl" || login?._tag === "External") && login.required;

/**
 * Whether Self tells a service such as NickServ its password with `IDENTIFY`: not at all,
 * or as each Session begins and whenever the service asks for it. It is apart from
 * `login`, and may be set with any of them, as a fallback when SASL fails.
 *
 * - `account`: a word sent before the password, as `IDENTIFY account password`, for a
 *   service that takes one. Left out, the password is sent alone, which most services
 *   take for the nick Self holds.
 * - `service`: the nick of the service to tell, such as `NickServ` or `NickServ@services`.
 * - `wait`: how many seconds Channels wait for the Ircd to say Self is logged in, before
 *   they are joined anyway.
 */
export const Identify = Schema.TaggedUnion({
  None: {},
  Service: {
    account: Schema.optionalKey(IdentifyWord),
    password: CredentialName,
    service: ServiceTarget,
    wait: Schema.Int.check(Schema.isBetween({ maximum: maxServiceWait, minimum: 0 })),
  },
});

/** The decoded form of {@link Identify}. */
export type Identify = typeof Identify.Type;

/**
 * Whether Self logs in as an IRC operator, with `OPER`, as each Session begins: not at all,
 * or as a name, with its Credential.
 */
export const Oper = Schema.TaggedUnion({
  Login: { name: OperName, password: CredentialName },
  None: {},
});

/** The decoded form of {@link Oper}. */
export type Oper = typeof Oper.Type;

/**
 * Whether Self presents a client certificate when it connects over TLS: not at all, or the
 * one held as a Credential, a PEM certificate and its private key.
 */
const ClientTls = Schema.TaggedUnion({
  Certificate: { certificate: CredentialName },
  None: {},
});

/** A Channel the Owner wants Self in, with its key named as a Credential. */
export const WantedChannel = Schema.Struct({
  key: Schema.optionalKey(CredentialName),
  name: Schema.String,
});

/** The decoded form of {@link WantedChannel}. */
export type WantedChannel = typeof WantedChannel.Type;

/** How many Lines of the Owner's own a Session may begin with. */
const maxLines = 16;

/** A Line written as text, which `/quote` would send. */
const QuotedLine = Schema.String.check(
  Schema.makeFilter((text: string) =>
    quoted(text) === undefined ? "must be a raw command /quote would send" : true
  )
);

/** The longest mode string, which fits a `MODE` on Self with any nick an Ircd allows. */
const maxUserModes = 64;

/**
 * User modes to set on Self, as one mode string of at most 64 characters: each `+` or `-`
 * followed by the letters it applies to, such as `+ix-w`, or empty for none. A user mode
 * that takes a parameter is set with a Line of the Owner's own instead.
 */
const UserModes = Schema.String.check(
  Schema.isPattern(/^(?:[+-][A-Za-z]+)*$/u),
  Schema.isMaxLength(maxUserModes)
);

/** An away message: text an `AWAY` can carry, and not empty, which would say Self is back. */
const AwayMessage = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.makeFilter((text: string) =>
    isRejected(away(text)) ? "must be text an AWAY can carry" : true
  )
);

/**
 * What the Owner wants to be true of one Network. It always arrives whole, and the Client
 * works out what changed, so joining, parting, and quitting are all a change of
 * Configuration.
 */
export const NetworkConfiguration = Schema.Struct({
  /**
   * The away message, said as each Session begins and whenever it changes, or left out
   * while the Owner is not away.
   */
  away: Schema.optionalKey(AwayMessage),
  /**
   * Whether Self says it is a bot, by setting the user mode the Ircd's `BOT` token names
   * as each Session begins. It is set only where the Ircd names one.
   */
  bot: Schema.Boolean,
  /** The Channels to be in, joined as each Session begins and whenever one is added. */
  channels: Schema.Array(WantedChannel),
  /**
   * Lines of the Owner's own sent as each Session begins, in order, after any login and
   * before Channels are joined: at most 16, each one that `/quote` would send. They hold
   * no Credential, so a password in one is in the clear.
   */
  commands: Schema.Array(QuotedLine).check(Schema.isMaxLength(maxLines)),
  /** Features to leave off, even where an Ircd offers them, such as `echo-message`. */
  declined: Schema.Array(FeatureName),
  /** Whether to stay connected to the Network. */
  enabled: Schema.Boolean,
  /** The WHATWG label to read bytes that are not UTF-8 with, until the Ircd says `UTF8ONLY`. */
  fallbackEncoding: FallbackEncoding,
  identify: Identify,
  login: Login,
  /** The nicks to use, the first preferred and the rest tried in turn. */
  nicks: Schema.NonEmptyArray(Schema.String),
  oper: Oper,
  /** The Credential holding the Ircd's password, sent as `PASS`. */
  password: Schema.optionalKey(CredentialName),
  realname: Schema.String,
  /** The Ircds to connect to, tried in turn. */
  servers: Schema.NonEmptyArray(IrcdAddress),
  tls: ClientTls,
  /** Set as each Session begins, before the Owner's own Lines are sent. */
  userModes: UserModes,
  username: Schema.String,
  /**
   * Whether Self asks who is in each Channel on joining it, to learn who is away and who
   * is logged in. Off suits a Network whose Channels are so large that asking is rude.
   */
  whoOnJoin: Schema.Boolean,
}).check(
  Schema.makeFilter((configuration) =>
    configuration.login._tag === "External" && configuration.tls._tag !== "Certificate"
      ? "login external needs tls.certificate"
      : true
  )
);

/** The decoded form of {@link NetworkConfiguration}. */
export type NetworkConfiguration = typeof NetworkConfiguration.Type;

const echoMessage = FeatureName.make("echo-message");

/**
 * The Features a Configuration declines: those the Owner named.
 * @param configuration - The Configuration, if there is one yet.
 * @returns Their names.
 */
export const declinedOf = (
  configuration: NetworkConfiguration | undefined
): readonly FeatureName[] => configuration?.declined ?? [];

/**
 * The Features a Configuration declines when asking for caps: those the Owner named, and
 * `echo-message` while Self tells a service, since the Ircd would echo the Credential back
 * as a Message. It only stops the cap being asked for. A Connection
 * that already has it keeps the Feature on, so each echo is still matched to its Message.
 * @param configuration - The Configuration, if there is one yet.
 * @returns Their names.
 */
export const declinedToRequest = (
  configuration: NetworkConfiguration | undefined
): readonly FeatureName[] => {
  const declined = declinedOf(configuration);

  return configuration?.identify._tag === "Service" && !declined.includes(echoMessage)
    ? [...declined, echoMessage]
    : declined;
};

/**
 * The Credentials a Configuration names: its Ircd password, its login's, the one told to
 * a service, its client certificate's, its operator's, and each Channel's key.
 * @param configuration - The Configuration.
 * @returns Their names.
 */
export const credentialsOf = (configuration: NetworkConfiguration): ReadonlySet<CredentialName> =>
  new Set([
    ...(configuration.password === undefined ? [] : [configuration.password]),
    ...("password" in configuration.login ? [configuration.login.password] : []),
    ...(configuration.identify._tag === "Service" ? [configuration.identify.password] : []),
    ...(configuration.tls._tag === "Certificate" ? [configuration.tls.certificate] : []),
    ...(configuration.oper._tag === "None" ? [] : [configuration.oper.password]),
    ...configuration.channels.flatMap((channel) =>
      channel.key === undefined ? [] : [channel.key]
    ),
  ]);
