/**
 * twitch.ts — everything we ask Twitch.
 *
 * We need three things from Twitch:
 *   1. A token that proves who our app is         (getAppAccessToken)
 *   2. A streamer's numeric ID from their name    (getUserByLogin)
 *   3. That streamer's recent past broadcasts     (getArchiveVods)
 *
 * WHY A TOKEN AT ALL?
 * Twitch won't answer anonymous requests. Every call must carry an
 * "access token". There are two kinds:
 *   - a USER token: "this app is acting for the logged-in person X"
 *   - an APP token: "this is just the app itself"
 * We only read public data (anyone can see a streamer's VOD list), so the
 * simpler app token is enough. Getting one is called the "client
 * credentials flow": we send our app's ID and secret, Twitch sends a token.
 *
 * API facts in this file were checked against Twitch's docs on 2026-11-30:
 *   https://dev.twitch.tv/docs/authentication/getting-tokens-oauth/
 *   https://dev.twitch.tv/docs/api/videos/
 *   https://dev.twitch.tv/docs/api/get-started
 */

import { fetchJson } from "./http.ts";

/** The two values every Twitch API call must send. */
export interface TwitchAuth {
  clientId: string;
  accessToken: string;
}

/** The parts of a Twitch user that we use. (The real object has more.) */
export interface TwitchUser {
  /** Numeric ID as text, e.g. "141981764". Other endpoints want this. */
  id: string;
  /** Lowercase name from the channel URL, e.g. "twitchdev". */
  login: string;
  /** Name as shown on the site, e.g. "TwitchDev". */
  display_name: string;
}

/** The parts of a Twitch video that we use. */
export interface TwitchVideo {
  id: string;
  title: string;
  /** When the video was created, e.g. "2026-11-29T18:00:00Z". */
  created_at: string;
  /** Length as text, e.g. "6h26m14s". Parsed in time.ts. */
  duration: string;
  /** Link to the video page. */
  url: string;
  /** "archive" = a past live stream. Also "highlight" and "upload". */
  type: string;
}

/**
 * Twitch wraps every list in an object with a `data` array:
 *     { "data": [ ...items ], "pagination": { ... } }
 * `<T>` lets us reuse this one wrapper type for users and for videos.
 */
interface TwitchList<T> {
  data: T[];
}

/** Builds the two headers Twitch requires on every API request. */
function authHeaders(auth: TwitchAuth): Record<string, string> {
  return {
    // "Bearer" is the standard word that precedes an OAuth token.
    Authorization: `Bearer ${auth.accessToken}`,
    "Client-Id": auth.clientId,
  };
}

/**
 * Step 1: trade our client ID + secret for an app access token.
 *
 * This is a POST (we are asking Twitch to create something, a token),
 * and the values go in the request BODY, encoded like an HTML form. The
 * body is the right place for a secret: URLs get written into logs and
 * browser history, bodies generally don't.
 */
export async function getAppAccessToken(
  clientId: string,
  clientSecret: string,
): Promise<string> {
  // URLSearchParams builds "a=1&b=2" text and escapes special characters.
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "client_credentials", // the name of this flow
  });

  const result = await fetchJson<{ access_token?: unknown }>(
    "https://id.twitch.tv/oauth2/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    },
  );

  // Runtime check: types are only promises (see http.ts), so confirm the
  // one field we depend on really arrived as text.
  if (typeof result.access_token !== "string") {
    throw new Error("Twitch token response had no access_token.");
  }
  return result.access_token;
}

/**
 * Step 2: look up a streamer by channel name.
 *
 * WHY? People know streamers by name ("twitch.tv/somename"), but the
 * videos endpoint only accepts the numeric user ID. This call converts.
 */
export async function getUserByLogin(auth: TwitchAuth, login: string): Promise<TwitchUser> {
  const url = new URL("https://api.twitch.tv/helix/users");
  // searchParams.set adds "?login=..." and escapes it safely. Always build
  // URLs this way instead of gluing strings: it prevents broken or
  // malicious input from changing the meaning of the URL.
  url.searchParams.set("login", login.toLowerCase());

  const result = await fetchJson<TwitchList<TwitchUser>>(url.toString(), {
    headers: authHeaders(auth),
  });

  // An unknown name is NOT an HTTP error on this endpoint; Twitch answers
  // 200 with an empty list. So "not found" has to be detected here.
  const user = result.data[0];
  if (user === undefined) {
    throw new Error(`No Twitch channel named "${login}".`);
  }
  return user;
}

/**
 * Step 3: list a streamer's most recent past broadcasts, newest first.
 *
 * `type=archive` filters out highlights and uploads. Those are edited
 * videos, so their timeline does not line up with real time and our
 * subtraction would be meaningless for them.
 *
 * `first` is how many to return (Twitch allows up to 100 per request).
 */
export async function getArchiveVods(
  auth: TwitchAuth,
  userId: string,
  first = 10,
): Promise<TwitchVideo[]> {
  const url = new URL("https://api.twitch.tv/helix/videos");
  url.searchParams.set("user_id", userId);
  url.searchParams.set("type", "archive");
  url.searchParams.set("first", String(first));

  const result = await fetchJson<TwitchList<TwitchVideo>>(url.toString(), {
    headers: authHeaders(auth),
  });
  return result.data;
}
