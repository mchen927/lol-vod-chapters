/**
 * pipeline.test.ts — runs the whole recipe against FAKE API replies.
 *
 * THE PROBLEM
 * findGamesInVod talks to Riot over the internet. A test that needs the
 * internet, a valid key and a real streamer would be slow, would break
 * every 24 hours when the key expires, and would give different answers
 * every day.
 *
 * THE SOLUTION: "MOCKING"
 * All our network traffic goes through one function, the global `fetch`.
 * For the length of a test we swap it for our own function that returns
 * canned replies. Our code can't tell the difference, so we get to test
 * the real logic with data we fully control.
 *
 * This also checks the REQUESTS we send (right URL, seconds not
 * milliseconds, API key in the header), which is where integration bugs
 * usually hide.
 */

import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";

import { findGamesInVod } from "./pipeline.ts";
import type { TwitchVideo } from "./twitch.ts";

// Undo the fetch swap after every test so tests can't affect each other.
afterEach(() => mock.restoreAll());

const STREAMER = "puuid-of-streamer";

/** A VOD that starts at 18:00:00 UTC and lasts 3 hours. */
const vod: TwitchVideo = {
  id: "111",
  title: "Test stream",
  created_at: "2026-11-29T18:00:00Z",
  duration: "3h0m0s",
  url: "https://www.twitch.tv/videos/111",
  type: "archive",
};
const VOD_START_MS = Date.UTC(2026, 10, 29, 18, 0, 0);

/** Builds a fake Riot match in the shape riot.ts expects. */
function fakeMatch(id: string, startMs: number, champion: string, enemy: string) {
  return {
    metadata: { matchId: id },
    info: {
      gameStartTimestamp: startMs,
      gameDuration: 30 * 60,
      queueId: 420,
      participants: [
        { puuid: STREAMER, championName: champion, teamPosition: "JUNGLE", teamId: 100, win: true, kills: 7, deaths: 2, assists: 9 },
        { puuid: "ally", championName: "Ahri", teamPosition: "MIDDLE", teamId: 100, win: true, kills: 1, deaths: 1, assists: 1 },
        { puuid: "enemy-jungler", championName: enemy, teamPosition: "JUNGLE", teamId: 200, win: false, kills: 3, deaths: 6, assists: 4 },
      ],
    },
  };
}

test("findGamesInVod returns chapters in video order with correct links", async () => {
  // Two games: one 100 minutes in, one 20 minutes in. A third match ended
  // before the stream began; the lookback padding will fetch it and the
  // overlap check must throw it away.
  const matches: Record<string, unknown> = {
    NA1_LATE: fakeMatch("NA1_LATE", VOD_START_MS + 100 * 60_000, "Lee Sin", "Graves"),
    NA1_EARLY: fakeMatch("NA1_EARLY", VOD_START_MS + 20 * 60_000, "Viego", "Nidalee"),
    NA1_BEFORE: fakeMatch("NA1_BEFORE", VOD_START_MS - 80 * 60_000, "Elise", "Kindred"),
  };

  // Every request our code makes is recorded here so we can inspect it.
  const requests: { url: string; apiKey: string | null }[] = [];

  mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, apiKey: new Headers(init?.headers).get("x-riot-token") });

    // Reply to the match-list request (newest first, like the real API).
    if (url.includes("/by-puuid/")) {
      return Response.json(Object.keys(matches));
    }
    // Reply to a single-match request: the ID is the last path segment.
    const id = url.slice(url.lastIndexOf("/") + 1);
    return Response.json(matches[id]);
  });

  const chapters = await findGamesInVod({
    riotApiKey: "RGAPI-test",
    routing: "americas",
    puuid: STREAMER,
    vod,
  });

  // The pre-stream match is gone and the rest are sorted by position.
  assert.deepEqual(
    chapters.map((c) => c.matchId),
    ["NA1_EARLY", "NA1_LATE"],
  );

  const first = chapters[0];
  assert.ok(first !== undefined);
  assert.equal(first.champion, "Viego");
  assert.equal(first.role, "JUNGLE");
  assert.equal(first.opponentChampion, "Nidalee"); // same role, other team
  assert.equal(first.offsetSeconds, 20 * 60);
  assert.equal(first.url, "https://www.twitch.tv/videos/111?t=0h20m0s");
  assert.equal(first.queue, "Ranked Solo/Duo");

  // Now check what we SENT to Riot.
  const listRequest = new URL(requests[0]?.url ?? "");
  assert.equal(listRequest.hostname, "americas.api.riotgames.com");
  // Seconds, not milliseconds, and starting 90 minutes before the VOD.
  assert.equal(listRequest.searchParams.get("startTime"), String(VOD_START_MS / 1000 - 90 * 60));
  assert.equal(listRequest.searchParams.get("endTime"), String(VOD_START_MS / 1000 + 3 * 3600));
  // The key travelled in the header on every request.
  assert.ok(requests.every((r) => r.apiKey === "RGAPI-test"));
});

test("findGamesInVod returns an empty list when nothing was played", async () => {
  mock.method(globalThis, "fetch", async () => Response.json([]));

  const chapters = await findGamesInVod({
    riotApiKey: "RGAPI-test",
    routing: "europe",
    puuid: STREAMER,
    vod,
  });
  assert.deepEqual(chapters, []);
});
