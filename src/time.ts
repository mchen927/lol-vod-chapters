/**
 * time.ts — pure time math. No network calls live in this file.
 *
 * WHY A SEPARATE FILE?
 * The whole project rests on one subtraction:
 *
 *     position in video = (when the game started) - (when the VOD started)
 *
 * Getting that wrong by a unit (seconds vs milliseconds) or a format
 * ("6h26m14s" vs a number) silently produces garbage timestamps. So the
 * math lives here as small "pure functions": same input always gives the
 * same output, and nothing outside the function is touched. Pure functions
 * are the easiest code to test, and time.test.ts tests every one of them
 * without needing the internet or any API key.
 *
 * UNITS CHEAT SHEET (the #1 source of bugs in this project)
 *   Twitch `created_at`           -> text, e.g. "2026-11-29T18:00:00Z"
 *   Twitch `duration`             -> text, e.g. "6h26m14s"
 *   Riot `startTime` / `endTime`  -> epoch SECONDS      (what we send)
 *   Riot `gameStartTimestamp`     -> epoch MILLISECONDS (what we receive)
 *   Riot `gameDuration`           -> SECONDS
 *
 * "Epoch" time = how long since midnight UTC on 1 Jan 1970. It is just one
 * number, so two times can be compared or subtracted with no time-zone
 * headaches. Inside this project every moment is epoch MILLISECONDS (the
 * unit JavaScript's Date uses), and we convert only at the edges.
 */

/** One second, expressed in milliseconds. Named so the code reads clearly. */
const MS_PER_SECOND = 1000;

/**
 * Turns Twitch's duration text into a number of seconds.
 *
 *   "6h26m14s" -> 23174      "3m21s" -> 201      "45s" -> 45
 *
 * Twitch leaves out parts that are zero (a 3-minute video has no "h"),
 * so every part must be optional.
 *
 * Throws an Error on text it doesn't understand. Failing loudly is
 * deliberate: returning 0 for bad input would make a broken VOD look like
 * a VOD with no games in it, and we'd never notice the bug.
 */
export function parseTwitchDuration(text: string): number {
  // Regular expression, piece by piece:
  //   ^ and $        the pattern must cover the WHOLE string
  //   (?:(\d+)h)?    optionally: some digits followed by "h"
  //                  (\d+) "captures" the digits so we can read them below
  //                  (?: ) groups without capturing, ? makes it optional
  //   ...then the same for "m" and "s".
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(text);

  // `match` is null when the text doesn't fit. An empty string technically
  // fits (all three parts are optional), so reject that explicitly too.
  if (match === null || text.length === 0) {
    throw new Error(`Unrecognized Twitch duration: "${text}"`);
  }

  // match[1], [2], [3] are the captured digits, or undefined if that part
  // was missing. `?? "0"` means "if undefined, use the text 0 instead".
  const hours = Number(match[1] ?? "0");
  const minutes = Number(match[2] ?? "0");
  const seconds = Number(match[3] ?? "0");

  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * Turns Twitch's timestamp text into epoch milliseconds.
 *
 *   "2026-11-29T18:00:00Z" -> 1795975200000
 *
 * The trailing "Z" means UTC. Date.parse understands this format natively.
 */
export function parseTimestamp(text: string): number {
  const ms = Date.parse(text);

  // Date.parse returns NaN ("not a number") for text it can't read,
  // instead of throwing. We convert that into a real error.
  if (Number.isNaN(ms)) {
    throw new Error(`Unrecognized timestamp: "${text}"`);
  }
  return ms;
}

/**
 * Milliseconds -> whole seconds, rounding DOWN.
 * Used when sending times to Riot, which wants seconds.
 */
export function msToSeconds(ms: number): number {
  return Math.floor(ms / MS_PER_SECOND);
}

/**
 * Formats a number of seconds the way Twitch's own links do.
 *
 *   3723 -> "1h2m3s"
 *
 * A VOD link ending in "?t=1h2m3s" opens the video at that position.
 */
export function formatOffset(totalSeconds: number): string {
  // Never produce a negative position; the earliest point is the start.
  const safe = Math.max(0, Math.floor(totalSeconds));

  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60); // % = remainder
  const seconds = safe % 60;

  return `${hours}h${minutes}m${seconds}s`;
}

/** The time window a VOD covers, in epoch milliseconds. */
export interface VodWindow {
  startMs: number;
  endMs: number;
}

/** Builds the window from Twitch's two text fields. */
export function vodWindow(createdAt: string, duration: string): VodWindow {
  const startMs = parseTimestamp(createdAt);
  const endMs = startMs + parseTwitchDuration(duration) * MS_PER_SECOND;
  return { startMs, endMs };
}

/** The outcome of placing one game on a VOD's timeline. */
export interface Placement {
  /** Seconds into the VOD where the game starts (never negative). */
  offsetSeconds: number;
  /** True if the game was already running when the stream went live. */
  startedBeforeVod: boolean;
  /** True if the VOD ends before the game does. */
  cutOffByVodEnd: boolean;
}

/**
 * THE CORE OF THE PROJECT.
 *
 * Given a VOD's window and one game's start and length, decide whether the
 * game is visible in the VOD and, if so, where.
 *
 * Returns null when the game and the VOD don't overlap at all.
 *
 * Picture both on one timeline:
 *
 *   VOD:        |=========================|
 *   game A:  |-----|                           starts before the VOD
 *   game B:            |-----|                 fully inside
 *   game C:                           |-----|  runs past the end
 *   game D:                                 |-----|  no overlap -> null
 *
 * `delaySeconds` is the streamer's broadcast delay. Many streamers show
 * their game a few minutes late so opponents can't watch their screen.
 * With a 3-minute delay, a game that really started at 18:00:00 appears in
 * the video 3 minutes later than the plain subtraction says, so we add it.
 */
export function placeGameInVod(
  vod: VodWindow,
  gameStartMs: number,
  gameDurationSeconds: number,
  delaySeconds = 0,
): Placement | null {
  // Shift the game to where it APPEARS on stream.
  const shownStartMs = gameStartMs + delaySeconds * MS_PER_SECOND;
  const shownEndMs = shownStartMs + gameDurationSeconds * MS_PER_SECOND;

  // Two ranges overlap only if each one starts before the other ends.
  const overlaps = shownStartMs < vod.endMs && shownEndMs > vod.startMs;
  if (!overlaps) {
    return null;
  }

  const rawOffsetSeconds = (shownStartMs - vod.startMs) / MS_PER_SECOND;

  return {
    // Game A in the picture gets a negative raw offset. You can't seek to
    // before the video starts, so clamp to 0 and flag it instead.
    offsetSeconds: Math.max(0, Math.floor(rawOffsetSeconds)),
    startedBeforeVod: rawOffsetSeconds < 0,
    cutOffByVodEnd: shownEndMs > vod.endMs,
  };
}
