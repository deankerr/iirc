/**
 * The resolver: a link in, its Preview or nothing out. A link's Preview is worked out by the
 * link rules the first time a Message that holds it is drawn, and kept by link for as long
 * as the page is open, so a link shown again is not worked out again.
 *
 * A rule that shows at once makes no request. One that reads asks its site for one JSON
 * answer, straight from the browser, and the Preview appears once that answer is decoded.
 * A read that fails in any way, and a link the rules leave to the Daemon, which nothing reads
 * yet, have no Preview, and nothing outside can tell those apart from a Preview still being
 * worked out.
 *
 * @packageDocumentation
 */
import { useAtomValue } from "@effect/atom-react";
import { planOf } from "@iirc/link-rules";
import type { Preview } from "@iirc/link-rules";
import { Effect, Option } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { AsyncResult, Atom } from "effect/reactivity";

/**
 * The Preview of a link, worked out by its plan.
 * @param link - The link, as a Message holds it.
 * @returns Its Preview, or none.
 */
export const resolve = (
  link: string
): Effect.Effect<Option.Option<Preview>, never, HttpClient.HttpClient> => {
  const plan = planOf(link);

  switch (plan._tag) {
    case "Show": {
      return Effect.succeedSome(plan.preview);
    }

    case "Read": {
      return HttpClient.get(plan.address).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(plan.answer)),
        Effect.option,
        // A trace header would make the browser ask the site before reading, which YouTube's
        // oEmbed refuses, so the read carries none.
        Effect.provideService(HttpClient.TracerPropagationEnabled, false)
      );
    }

    case "Ask": {
      return Effect.succeedNone;
    }

    default: {
      return plan satisfies never;
    }
  }
};

/**
 * The browser's own `fetch`, which reads a site's answer from the page. It sends no cookie
 * to another origin, and the page's policy sends no referrer.
 */
const runtime = Atom.runtime(FetchHttpClient.layer);

/** The Preview of a link, by the link, while it is worked out and once it is. */
const previewOf = Atom.family((link: string) => runtime.atom(resolve(link)).pipe(Atom.keepAlive));

/**
 * The Preview of a link.
 * @param link - The link, as a Message holds it.
 * @returns Its Preview, or nothing while it is worked out or when it has none.
 */
export const usePreview = (link: string): Preview | undefined =>
  Option.getOrUndefined(Option.flatten(AsyncResult.value(useAtomValue(previewOf(link)))));
