/**
 * A Preview, as plain data: what is shown of a link beyond its address. It has words, one
 * piece of media, or both, and never neither: not having a Preview is the only other state.
 *
 * @packageDocumentation
 */

/** What a Preview says of a link: a title, and perhaps a description and the site's name. */
export interface Words {
  readonly title: string;
  readonly description?: string;
  readonly site?: string;
}

/** An image, loaded straight from where it is. An animated one moves once drawn. */
export interface Image {
  readonly _tag: "Image";
  readonly src: string;
  readonly animated: boolean;
}

/** A video, loaded straight from where it is, with a still to show before it plays. */
export interface Video {
  readonly _tag: "Video";
  readonly src: string;
  readonly poster?: string;
}

/** A sound, loaded straight from where it is. */
export interface Sound {
  readonly _tag: "Sound";
  readonly src: string;
}

/** Another site's player, framed only once pressed, with a still to show until then. */
export interface Player {
  readonly _tag: "Player";
  readonly frame: string;
  readonly poster?: string;
}

/** The one piece of media a Preview shows. */
export type Media = Image | Video | Sound | Player;

/**
 * A Preview of a link: words, media, or both.
 *
 * `link` is the address it is a Preview of, which opens when its media is opened larger.
 */
export type Preview =
  | { readonly link: string; readonly words: Words; readonly media?: Media }
  | { readonly link: string; readonly words?: undefined; readonly media: Media };
