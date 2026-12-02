/**
 * riot.ts — everything we ask Riot Games.
 *
 * We need three things from Riot:
 *   1. A player's permanent ID from their Riot ID      (getAccountByRiotId)
 *   2. The IDs of matches they played in a time window (getMatchIds)
 *   3. The details of one match                        (getMatch)
 *
 * AUTHENTICATION
 * Much simpler than Twitch: one API key, sent in a header named
 * "X-Riot-Token" on every request. No token exchange.
 *
 * TWO KINDS OF KEY
 *   - Development key: free, instant, stops working after 24 hours, and is
 *     only for prototyping. This is what Phase 1 uses.
 *   - Production key: needs an application to Riot. Required before the
 *     project is released to other people.
 *
 * "ROUTING": WHICH SERVER TO ASK
 * Riot splits its API across regional hosts. For match data:
 *   americas -> NA, BR, LAN, LAS        europe -> EUW, EUNE, TR, RU, ME1
 *   asia     -> KR, JP                  sea    -> OCE, SG2, TW2, VN2
 * Ask the wrong one and the player's matches simply aren't there.
 *
 * API facts in this file were checked on 2026-11-30 against Riot's match-v5
 * reference (developer.riotgames.com/api-details/match-v5) and Riot's
 * developer policy page for account-v1. Anything NOT verified is marked.
 */

import { fetchJson, HttpError } from "./http.ts";

/** The regional hosts that serve match data. */
export type RiotRouting = "americas" | "asia" | "europe" | "sea";

/** All valid routing values, for checking user input at runtime. */
export const RIOT_ROUTINGS: readonly RiotRouting[] = ["americas", "asia", "europe", "sea"];

/** A Riot account. `puuid` is the permanent ID every other call needs. */
export interface RiotAccount {
  /**
   * "Player Universally Unique ID": a long string that never changes,
   * even when the player renames themselves. Always store this, never
   * the display name.
   */
  puuid: string;
  gameName: string;
  tagLine: string;
}

/** One player's row inside a match. (The real object has ~100 fields.) */
export interface MatchParticipant {
  puuid: string;
  championName: string;
  /**
   * The role Riot's server thinks the player actually played:
   * "TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY" (= support), or ""
   * in modes without lanes such as ARAM. Riot's own notes recommend this
   * field over the similar `individualPosition`.
   */
  teamPosition: string;
  /** 100 = blue side, 200 = red side. */
  teamId: number;
  /**
   * Whether Riot says this player won. Don't use this alone to decide a
   * game's result: in all 4 remakes we checked, one whole team had `true`
   * and the other had `false`. See gameResult in pipeline.ts.
   */
  win: boolean;
  /**
   * Seems to be true for remakes. The "?" means it might be missing, so
   * the code must work without it. UNVERIFIED: Riot's docs don't clearly
   * explain this field. See gameResult in pipeline.ts for what we checked.
   */
  gameEndedInEarlySurrender?: boolean;
  kills: number;
  deaths: number;
  assists: number;
}

/** The parts of a match that we use. */
export interface Match {
  metadata: { matchId: string };
  info: {
    /** When the game started, in epoch MILLISECONDS. */
    gameStartTimestamp: number;
    /** Game length in SECONDS (for any match after patch 11.20, Oct 2021). */
    gameDuration: number;
    /** Which queue, e.g. 420 = Ranked Solo/Duo. See queueName below. */
    queueId: number;
    participants: MatchParticipant[];
  };
}

function riotHeaders(apiKey: string): Record<string, string> {
  return { "X-Riot-Token": apiKey };
}

/**
 * Step 1: turn a Riot ID ("GameName#TAG") into an account with a puuid.
 *
 * UNVERIFIED ASSUMPTION: this always asks the "americas" host. Every
 * example we checked does so, and my understanding is that accounts are
 * global so any host returns the same answer, but that was not confirmed
 * in Riot's docs. If lookups fail for a non-American player, test this
 * first.
 */
export async function getAccountByRiotId(
  apiKey: string,
  gameName: string,
  tagLine: string,
): Promise<RiotAccount> {
  // Names can contain spaces and non-English characters. Those are not
  // allowed raw inside a URL path, so encodeURIComponent escapes them
  // ("Hide on bush" -> "Hide%20on%20bush").
  const url =
    "https://americas.api.riotgames.com/riot/account/v1/accounts/by-riot-id/" +
    `${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`;

  try {
    return await fetchJson<RiotAccount>(url, { headers: riotHeaders(apiKey) });
  } catch (error) {
    // Translate the two most likely failures into plain advice. Any other
    // error is re-thrown untouched so we don't hide real problems.
    if (error instanceof HttpError && error.status === 404) {
      throw new Error(`No Riot account "${gameName}#${tagLine}". Check the spelling and tag.`);
    }
    if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
      throw new Error(
        "Riot rejected the API key. Development keys expire after 24 hours: " +
          "regenerate it at developer.riotgames.com and update .env.",
      );
    }
    throw error;
  }
}

/**
 * Step 2: IDs of a player's matches between two moments.
 *
 * This seems to list matches that ENDED between those moments, no matter
 * when they started. UNVERIFIED: Riot's docs don't say. The comment above
 * LOOKBACK_SECONDS in pipeline.ts explains how we tested it.
 *
 * NOTE THE UNITS: Riot wants startTime/endTime in epoch SECONDS here,
 * even though match details come back in milliseconds.
 *
 * Returns IDs like "NA1_4873621950", at most 100 (Riot's limit per call).
 * A single stream never contains that many games, so one call is enough.
 */
export async function getMatchIds(
  apiKey: string,
  routing: RiotRouting,
  puuid: string,
  startSeconds: number,
  endSeconds: number,
): Promise<string[]> {
  const url = new URL(
    `https://${routing}.api.riotgames.com/lol/match/v5/matches/by-puuid/${encodeURIComponent(puuid)}/ids`,
  );
  url.searchParams.set("startTime", String(startSeconds));
  url.searchParams.set("endTime", String(endSeconds));
  url.searchParams.set("count", "100");

  return fetchJson<string[]>(url.toString(), { headers: riotHeaders(apiKey) });
}

/** Step 3: full details for one match. */
export async function getMatch(
  apiKey: string,
  routing: RiotRouting,
  matchId: string,
): Promise<Match> {
  const url = `https://${routing}.api.riotgames.com/lol/match/v5/matches/${encodeURIComponent(matchId)}`;
  const match = await fetchJson<Match>(url, { headers: riotHeaders(apiKey) });

  // Runtime check of the fields our time math depends on. If Riot ever
  // changes or omits them we want a clear error here, not a wrong
  // timestamp three functions later.
  if (
    typeof match.info?.gameStartTimestamp !== "number" ||
    typeof match.info?.gameDuration !== "number" ||
    !Array.isArray(match.info?.participants)
  ) {
    throw new Error(`Match ${matchId} is missing expected fields.`);
  }
  return match;
}

/**
 * Human names for the most common queue IDs.
 *
 * These four are written from memory and were NOT re-checked against
 * Riot's list. Riot publishes the full, authoritative list as
 * "queues.json" in its developer docs; a later phase should load that
 * instead of hard-coding.
 */
const QUEUE_NAMES: Record<number, string> = {
  400: "Normal Draft",
  420: "Ranked Solo/Duo",
  440: "Ranked Flex",
  450: "ARAM",
};

/** Falls back to showing the raw number for queues not in the table. */
export function queueName(queueId: number): string {
  return QUEUE_NAMES[queueId] ?? `Queue ${queueId}`;
}
