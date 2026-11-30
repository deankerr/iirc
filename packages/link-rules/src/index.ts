/**
 * Previews and the link rules: the shape of a Preview, and what a link is, worked out from
 * its address alone. Pure: it reads no clock and does no I/O, so any Frontend can work out
 * the same Previews.
 *
 * @packageDocumentation
 */
export type { Image, Media, Player, Preview, Sound, Video, Words } from "./preview.ts";

export { hostsFramed, hostsRead, planOf } from "./rules.ts";

export type { Plan } from "./rules.ts";
