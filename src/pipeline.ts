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

/**
 * How a game ended. The "|" means "or", so a result must be exactly one of
 * these three words. This is called a union type.
 *
 * WHY NOT KEEP `win` AND ADD `isRemake`? Then a game could be marked as
 * both a win and a remake. With one value, that can't happen.
 */
export type GameResult = "win" | "loss" | "remake";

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
  /**
   * The streamer's win or loss, or "remake" if the game was remade.
   * "remake" doesn't include penalties: Riot can still give an AFK player
   * a loss for a remake.
   */
  result: GameResult;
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

/*
 * WHY SEARCH BEFORE AND AFTER THE VOD?
 * Riot's match search seems to use when a game ENDS, not when it starts.
 * The two constants below make the search longer, so it doesn't miss games
 * near the start or end of the VOD. This may find games that aren't in the
 * VOD, but placeGameInVod drops them. The only cost is a few more requests.
 *
 * UNVERIFIED: Riot's docs don't say which time the search uses. On
 * 2026-12-01, we tested 6 games from one stream, from 80 to 2249 seconds
 * long. Each one was found only when the search included its end.
 */

/**
 * How far before the VOD's start we ask Riot to look.
 *
 * WHY? With a stream delay, a game can really end just before the VOD
 * starts, but its ending still shows on stream. We need to look back by at
 * least the length of the delay, and 90 minutes is far more than most
 * streamers should need.
 *
 * Without a delay, we shouldn't need this, even if the streamer goes live
 * during a game. That game ends after the VOD starts, so a search that
 * starts with the VOD would find it.
 */
const LOOKBACK_SECONDS = 90 * 60;

/**
 * How far past the VOD's end we ask Riot to look.
 *
 * WHY? A game can still be going when the VOD ends. It ends later, so a
 * search that stops with the VOD would miss it.
 *
 * WHY 90 MINUTES? It should be long enough for almost any game to finish.
 * It's our choice, not a Riot limit. We'd miss a game that ends more than
 * 90 minutes after the VOD does. This also can't find a game that's still
 * being played, because we only expect the search to list finished games.
 */
const LOOKAHEAD_SECONDS = 90 * 60;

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
 * Decides whether a game was a win, a loss or a remake for this player.
 *
 * WHY CHECK FOR A REMAKE FIRST? Riot still sets `win` for remakes. In the
 * 4 remakes we found, the streamer had win: true once and win: false three
 * times. Checking `win` first would call them 1 win and 3 losses.
 *
 * WHAT ABOUT EARLY SURRENDERS WHEN SOMEONE IS AFK? They aren't remakes, so
 * they still count as a win or loss. Despite its name,
 * gameEndedInEarlySurrender was false in both likely examples we found.
 * Those games were surrendered at 5m23s and 12m26s. In each one, 4 of the
 * 5 players on the losing team had challenges.hadAfkTeammate set to 1.
 * Nobody had it set to 1 in the 4 remakes, so it can't be used to find
 * them.
 *
 * UNVERIFIED: Riot's docs don't clearly say what gameEndedInEarlySurrender
 * means, so this rule is based on real games. We made it using 1 stream
 * with 1 remake. On 2026-12-01, we checked it on 176 games in 10 streams,
 * including that one:
 *   - It was true for all 10 players in 4 games (69 to 80 seconds long).
 *     3 of them weren't used to make the rule. We watched those 3 in the
 *     VODs, and all 3 were remakes.
 *   - It was false for all 10 players in the other 172 games, including
 *     62 that ended in a surrender. The shortest one was 5m23s long.
 * All of these games came from one streamer and one account. If a game's
 * result ever looks wrong, check this rule first.
 *
 * WHY NOT USE THE GAME'S LENGTH TOO? Riot's remake guide gives different
 * time limits in different places. Any limit we chose would be a guess,
 * and it could miss a real remake.
 */
function gameResult(player: MatchParticipant): GameResult {
  // "=== true" means false and missing (undefined) both skip this step.
  if (player.gameEndedInEarlySurrender === true) {
    return "remake";
  }
  // "a ? b : c" is a short if/else: use b if a is true, otherwise use c.
  return player.win ? "win" : "loss";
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
    return null; // found by the longer search, but not actually on stream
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
    // Adding "?t=1h2m3s" to a VOD link opens the video at that time.
    // Checked by hand on 2026-11-30: 4 of 4 links from one real VOD opened
    // in the right place (see "Findings" in README.md).
    url: `${vod.url}?t=${formatOffset(placement.offsetSeconds)}`,
    champion: me.championName,
    role: me.teamPosition,
    opponentChampion: opponent === null ? null : opponent.championName,
    result: gameResult(me),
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
    msToSeconds(window.endMs) + LOOKAHEAD_SECONDS,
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
