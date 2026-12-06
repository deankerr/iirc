/**
 * What the Network's own tests share: the in-memory Transport, Credentials held in a Map,
 * a Logger that keeps what was logged, and ways to wait for a Network to catch up. Not
 * part of the test kit's interface.
 *
 * @packageDocumentation
 */
import {
  Cause,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Option,
  Redacted,
  Scope,
} from "effect";
import type { LogLevel } from "effect";
import { TestClock } from "effect/testing";

import type { Client, Input, NetworkConfiguration } from "../client/index.ts";
import type { Reveal } from "../driver.ts";
import { defaultStopTimeout, makeNetworkOf } from "../network.ts";
import type { DecodersMissing, Network, NetworkOptions } from "../network.ts";
import type { FallbackEncoding } from "../protocol/line.ts";
import { Transport } from "../transport.ts";
import { makeMemoryTransport } from "./memory-transport.ts";
import type { MemoryTransport } from "./memory-transport.ts";

/** 2026-01-01T00:00:00Z, where every test's clock starts. */
export const epoch = 1_767_225_600_000;

/** One line logged. */
interface Logged {
  readonly level: LogLevel.LogLevel;
  readonly message: unknown;
}

/** What a Network runs on in a test. */
export interface World {
  readonly memory: MemoryTransport;
  /** The Credentials held, by name, which `reveal` gives. A test sets and changes them. */
  readonly held: Map<string, string>;
  readonly reveal: Reveal;
  readonly logged: Logged[];
}

/**
 * Lets every other fiber run until nothing is left to do, which the in-memory Transport
 * reaches quickly, as nothing it does waits on the outside world.
 */
export const settle: Effect.Effect<void> = Effect.gen(function* () {
  for (let turn = 0; turn < 200; turn += 1) {
    yield* Effect.yieldNow;
  }
});

/** What a test may set of a Network. Its Credentials come from the world unless it says. */
export type Starting = Partial<Omit<NetworkOptions, "configuration">> & {
  readonly configuration: NetworkConfiguration;
};

/**
 * Makes a Network on a world, in a Scope of its own, so a test can close it. Closing it
 * lets the stop run: if it is still waiting for Connections once every other fiber has
 * run, the TestClock moves past the stop's bound, so a test never hangs on a Connection
 * that never closes.
 * @param world - The world.
 * @param client - The Client to drive.
 * @param starting - The Configuration, and any other option.
 * @param missing - The decoders to report missing.
 * @returns The Network, and ways to close it.
 */
export const startNetwork = <S>(
  world: World,
  client: Client<S>,
  starting: Starting,
  missing?: () => readonly FallbackEncoding[]
): Effect.Effect<
  {
    readonly network: Network;
    readonly close: Effect.Effect<void>;
    /** Closes it from a fiber that was interrupted, as a signal stops a process. */
    readonly closeInterrupted: Effect.Effect<void>;
  },
  DecodersMissing
> =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();

    const network = yield* makeNetworkOf(
      client,
      { reveal: world.reveal, ...starting },
      missing
    ).pipe(
      Scope.provide(scope),
      Effect.provideService(Transport, world.memory.transport),
      Effect.onError(() => Scope.close(scope, Exit.void))
    );

    const bound = Duration.fromInputUnsafe(starting.stopTimeout ?? defaultStopTimeout);

    // Lets a closing fiber run, moving the clock past the stop's bound if it still waits,
    // and gives how it ended.
    const within = <A, E>(closing: Fiber.Fiber<A, E>) =>
      Effect.gen(function* () {
        yield* settle;

        if (closing.pollUnsafe() === undefined) {
          yield* TestClock.adjust(bound);
        }

        return yield* Fiber.await(closing);
      });

    const close = Effect.forkDetach(Scope.close(scope, Exit.void)).pipe(
      Effect.flatMap(within),
      Effect.flatMap((exit) => Effect.asVoid(exit))
    );

    // The Scope closes as the finalizer of a fiber interrupted from outside, as `runMain`
    // interrupts main: whatever is interruptible in that finalizer ends at once.
    const closeInterrupted = Effect.gen(function* () {
      const main = yield* Effect.forkDetach(
        Effect.ensuring(Effect.never, Scope.close(scope, Exit.void))
      );

      yield* settle;
      main.interruptUnsafe();
      const exit = yield* within(main);

      // The interrupt is how it was closed. Anything else is a finalizer that failed.
      yield* Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
        ? Effect.die(Cause.squash(exit.cause))
        : Effect.void;
    });

    return { close, closeInterrupted, network };
  });

/**
 * A Client that notes each input it is stepped with, in order, which is how a test sees
 * what a Network gave its Client.
 * @param client - The Client.
 * @returns The Client, and the inputs it has been stepped with so far.
 */
export const noting = <S>(client: Client<S>) => {
  const inputs: Input[] = [];

  const noted: Client<S> = {
    ...client,
    step: (state, input) => {
      inputs.push(input);

      return client.step(state, input);
    },
  };

  return { client: noted, inputs };
};

/**
 * Runs a test on a TestClock set to the epoch, with what is logged kept in the world.
 * @param test - The test, given a fresh world.
 * @returns A promise of its result.
 */
export const runTest = async <A, E>(test: (world: World) => Effect.Effect<A, E>): Promise<A> => {
  const held = new Map<string, string>();

  const world: World = {
    held,
    logged: [],
    memory: await Effect.runPromise(makeMemoryTransport),
    reveal: (name) =>
      Effect.sync(() => Option.map(Option.fromUndefinedOr(held.get(name)), Redacted.make)),
  };

  const keep = Logger.make(({ logLevel, message }) => {
    world.logged.push({ level: logLevel, message });
  });

  return await Effect.runPromise(
    Effect.andThen(TestClock.setTime(epoch), test(world)).pipe(
      Effect.provide(Layer.merge(TestClock.layer(), Logger.layer([keep])))
    )
  );
};
