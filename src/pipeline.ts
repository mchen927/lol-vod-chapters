/**
 * pipeline.ts — joins the Twitch side and the Riot side.
 *
 * time.ts knows the math, twitch.ts and riot.ts know how to fetch. This
 * file is the recipe that uses all three:
 *
 *   VOD (start + length)
 *      -> ask Riot for the player's matches in that window
 *      -> fetch each match
 *      -> place each one on the VOD's timeline
 *      -> return a list of "chapters"
 *
 * WHY IS THIS NOT INSIDE phase1.ts?
 * phase1.ts is a command-line program: it reads arguments and prints text.
 * This function takes plain values and returns plain data, with no
 * printing. That makes it reusable (Phase 2's server will call the same
 * function) and testable (pipeline.test.ts runs it with fake API replies).
 */

import { getMatch, getMatchIds, queueName } from "./riot.ts";
import type { Match, MatchParticipant, RiotRouting } from "./riot.ts";
import { formatOffset, msToSeconds, placeGameInVod, vodWindow } from "./time.ts";
import type { TwitchVideo } from "./twitch.ts";

/** One game found inside a VOD: everything the side panel will show. */
export interface GameChapter {
  matchId: string;
  /** Seconds into the VOD where this game starts. */
  offsetSeconds: number;
  /** Link that opens the VOD at this game. */
  url: string;
  champion: string;
  /** "TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY", or "" (no lanes). */
  role: string;
  /** The enemy in the same role, or null if it can't be determined. */
  opponentChampion: string | null;
  win: boolean;
  kills: number;
  deaths: number;
  assists: number;
  queue: string;
  /** True if the game was already running when the stream started. */
  startedBeforeVod: boolean;
  /** True if the VOD ends before this game does. */
  cutOffByVodEnd: boolean;
}

export interface FindGamesOptions {
  riotApiKey: string;
  routing: RiotRouting;
  /** The streamer's Riot account ID (see riot.ts). */
  puuid: string;
  /** The VOD to search, straight from twitch.ts. */
  vod: TwitchVideo;
  /** The streamer's broadcast delay in seconds. 0 if unknown. */
  delaySeconds?: number;
}

/**
 * How far before the VOD's start we ask Riot to look.
 *
 * WHY? A streamer may go live in the middle of a game. That game STARTED
 * before the VOD did, so a search beginning exactly at the VOD's start
 * could miss it. Looking 90 minutes earlier comfortably covers one long
 * game. Extra matches caught by the padding are harmless: placeGameInVod
 * drops anything that doesn't actually overlap the VOD.
 */
const LOOKBACK_SECONDS = 90 * 60;

/**
 * Finds the enemy laner: the participant on the OTHER team with the SAME
 * role. Returns null in modes with no roles (ARAM), where the question
 * has no answer.
 */
function findLaneOpponent(
  me: MatchParticipant,
  participants: MatchParticipant[],
): MatchParticipant | null {
  if (me.teamPosition === "") {
    return null;
  }
  const opponent = participants.find(
    (p) => p.teamId !== me.teamId && p.teamPosition === me.teamPosition,
  );
  return opponent ?? null; // .find gives undefined when nothing matches
}

/**
 * Converts one Riot match into a chapter, or null if it isn't in the VOD
 * or the player isn't in the match.
 */
function matchToChapter(
  match: Match,
  options: FindGamesOptions,
): GameChapter | null {
  const { vod, puuid, delaySeconds = 0 } = options;

  const placement = placeGameInVod(
    vodWindow(vod.created_at, vod.duration),
    match.info.gameStartTimestamp,
    match.info.gameDuration,
    delaySeconds,
  );
  if (placement === null) {
    return null; // caught by the lookback padding but not actually on stream
  }

  // A match has 10 participants. Find the row that is our streamer.
  const me = match.info.participants.find((p) => p.puuid === puuid);
  if (me === undefined) {
    // Should be impossible (we searched by this puuid), but if Riot's data
    // is ever inconsistent, skipping one game beats crashing the run.
    return null;
  }

  const opponent = findLaneOpponent(me, match.info.participants);

  return {
    matchId: match.metadata.matchId,
    offsetSeconds: placement.offsetSeconds,
    // NOT YET VERIFIED BY A REAL RUN: adding "?t=1h2m3s" to a VOD link is
    // how Twitch's own share button makes timestamped links. Phase 1's
    // manual check (click the links) is what confirms it.
    url: `${vod.url}?t=${formatOffset(placement.offsetSeconds)}`,
    champion: me.championName,
    role: me.teamPosition,
    opponentChampion: opponent === null ? null : opponent.championName,
    win: me.win,
    kills: me.kills,
    deaths: me.deaths,
    assists: me.assists,
    queue: queueName(match.info.queueId),
    startedBeforeVod: placement.startedBeforeVod,
    cutOffByVodEnd: placement.cutOffByVodEnd,
  };
}

/**
 * THE MAIN RECIPE. Returns the games in a VOD, earliest first.
 */
export async function findGamesInVod(options: FindGamesOptions): Promise<GameChapter[]> {
  const { riotApiKey, routing, puuid, vod } = options;
  const window = vodWindow(vod.created_at, vod.duration);

  // Riot wants SECONDS; our window is in milliseconds. Convert at the edge.
  const matchIds = await getMatchIds(
    riotApiKey,
    routing,
    puuid,
    msToSeconds(window.startMs) - LOOKBACK_SECONDS,
    msToSeconds(window.endMs),
  );

  const chapters: GameChapter[] = [];

  // Fetch matches ONE AT A TIME, on purpose.
  // Firing all requests at once (Promise.all) would be faster, but a
  // development key allows only a small number of requests per second.
  // A burst would trip the limit and trigger retries. For a dozen
  // matches, one-by-one is fast enough and never gets rate limited.
  for (const matchId of matchIds) {
    const match = await getMatch(riotApiKey, routing, matchId);
    const chapter = matchToChapter(match, options);
    if (chapter !== null) {
      chapters.push(chapter);
    }
  }

  // Riot lists newest first; a chapter list should read top to bottom in
  // the order things happen in the video.
  chapters.sort((a, b) => a.offsetSeconds - b.offsetSeconds);
  return chapters;
}
