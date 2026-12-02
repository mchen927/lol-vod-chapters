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
  // Seconds, not milliseconds. The search starts 90 minutes before the VOD
  // and stops 90 minutes after it. The VOD is 3 hours long.
  assert.equal(listRequest.searchParams.get("startTime"), String(VOD_START_MS / 1000 - 90 * 60));
  assert.equal(
    listRequest.searchParams.get("endTime"),
    String(VOD_START_MS / 1000 + 3 * 3600 + 90 * 60),
  );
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

// --- Games still going when the VOD ends ---------------------------------
// The fake searches above return the same games no matter what times we
// ask for, so they can't catch a search that stops too soon.

/**
 * Replaces fetch with a fake Riot search that uses the search times. It
 * only lists games that ENDED between startTime and endTime.
 *
 * WHY THE END? On 2026-12-01, we tested six real games. Each one was found
 * only when the search included its end. UNVERIFIED: Riot's docs don't say
 * which time the search uses. We also didn't test a game that ends at
 * exactly startTime or endTime, so including those here is a guess. This
 * test doesn't depend on it.
 *
 * ReturnType<typeof fakeMatch> means "whatever type fakeMatch returns", so
 * we don't have to write out that type again.
 */
function mockRiotByEndTime(matches: ReturnType<typeof fakeMatch>[]): void {
  mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));

    // Reply to the match-list request with games that ended in time.
    if (url.pathname.includes("/by-puuid/")) {
      const from = Number(url.searchParams.get("startTime"));
      const to = Number(url.searchParams.get("endTime"));
      const found = matches.filter((m) => {
        // The start is in milliseconds, but the length and search times
        // are in seconds. Change the start to seconds before adding.
        const endSeconds = m.info.gameStartTimestamp / 1000 + m.info.gameDuration;
        return endSeconds >= from && endSeconds <= to;
      });
      return Response.json(found.map((m) => m.metadata.matchId));
    }

    // Reply to a single-match request: the ID is the last path segment.
    const id = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
    return Response.json(matches.find((m) => m.metadata.matchId === id));
  });
}

test("a game still going when the VOD ends is found and marked as cut off", async () => {
  // The VOD ends at 180 minutes. Every fake game lasts 30 minutes.
  mockRiotByEndTime([
    // 60 to 90 minutes: fully inside the VOD.
    fakeMatch("NA1_INSIDE", VOD_START_MS + 60 * 60_000, "Viego", "Nidalee"),
    // 170 to 200 minutes: starts in the VOD, but ends after it.
    fakeMatch("NA1_CUT_OFF", VOD_START_MS + 170 * 60_000, "Lee Sin", "Graves"),
    // 210 to 240 minutes: starts after the VOD, so it must not be listed,
    // even if the search goes far enough to find it.
    fakeMatch("NA1_AFTER", VOD_START_MS + 210 * 60_000, "Elise", "Kindred"),
  ]);

  const chapters = await findGamesInVod({
    riotApiKey: "RGAPI-test",
    routing: "americas",
    puuid: STREAMER,
    vod,
  });

  assert.deepEqual(
    chapters.map((c) => c.matchId),
    ["NA1_INSIDE", "NA1_CUT_OFF"],
  );

  // The game inside the VOD isn't cut off, but the last one is.
  assert.equal(chapters[0]?.cutOffByVodEnd, false);
  assert.equal(chapters[1]?.cutOffByVodEnd, true);
  assert.equal(chapters[1]?.offsetSeconds, 170 * 60);
});

// --- Results: win, loss or remake ---------------------------------------
// In the first real run, an 80-second remake was shown as a WIN. Riot sent
// win: true for the streamer, and the code didn't check for a remake.

/**
 * Runs the pipeline on one fake game and returns that game's result.
 *
 * `outcome` holds the values Riot would send for the streamer. The "?"
 * means a value can be left out. This lets us test what happens when Riot
 * doesn't send gameEndedInEarlySurrender. The app doesn't use the last two
 * values, but they make the surrender tests more like real games.
 *
 * Use this once per test. It replaces fetch each time, and afterEach (at
 * the top of this file) puts the real one back when the test ends.
 */
async function resultFor(outcome: {
  win: boolean;
  gameEndedInEarlySurrender?: boolean;
  gameEndedInSurrender?: boolean;
  challenges?: { hadAfkTeammate?: number };
}) {
  const match = fakeMatch("NA1_RESULT", VOD_START_MS + 20 * 60_000, "JarvanIV", "Taliyah");

  // Change only the streamer's values. "..." copies every field from an
  // object. Because `outcome` comes second, its values replace any fields
  // in `p` that have the same name.
  const participants = match.info.participants.map((p) =>
    p.puuid === STREAMER ? { ...p, ...outcome } : p,
  );
  const reply = { ...match, info: { ...match.info, participants } };

  mock.method(globalThis, "fetch", async (input: string | URL | Request) =>
    String(input).includes("/by-puuid/")
      ? Response.json(["NA1_RESULT"])
      : Response.json(reply),
  );

  const chapters = await findGamesInVod({
    riotApiKey: "RGAPI-test",
    routing: "americas",
    puuid: STREAMER,
    vod,
  });

  // Make sure we're checking a real chapter. Without this, a missing game
  // would look the same as a missing result.
  const chapter = chapters[0];
  assert.ok(chapter !== undefined);
  return chapter.result;
}

test("a remake is a remake, even when Riot says the streamer won", async () => {
  // The same values Riot sent for game 18 in the real run.
  const result = await resultFor({ win: true, gameEndedInEarlySurrender: true });
  assert.equal(result, "remake");
});

test("a remake is a remake, even when Riot says the streamer lost", async () => {
  // Riot sent these values for 3 real remakes in other streams. We didn't
  // use those games to make the rule.
  const result = await resultFor({ win: false, gameEndedInEarlySurrender: true });
  assert.equal(result, "remake");
});

test("a normal win is a win", async () => {
  const result = await resultFor({ win: true, gameEndedInEarlySurrender: false });
  assert.equal(result, "win");
});

test("a normal loss is a loss", async () => {
  const result = await resultFor({ win: false, gameEndedInEarlySurrender: false });
  assert.equal(result, "loss");
});

test("an early surrender with an AFK teammate is a loss, not a remake", async () => {
  // Based on game 16 in the real run, which the streamer's team surrendered
  // at 12m26s. Four of the five players on that team had hadAfkTeammate: 1.
  // A game in another stream looked the same, but ended at 5m23s.
  // "Early surrender" in Riot's field name sounds like it covers this kind
  // of game, but the field was false for all 10 players in both games.
  const result = await resultFor({
    win: false,
    gameEndedInEarlySurrender: false,
    gameEndedInSurrender: true,
    challenges: { hadAfkTeammate: 1 },
  });
  assert.equal(result, "loss");
});

test("a game the enemy team surrenders is a win", async () => {
  // Based on games 22 and 23 in the real run. A surrender doesn't always
  // mean the streamer lost, because either team can surrender.
  const result = await resultFor({
    win: true,
    gameEndedInEarlySurrender: false,
    gameEndedInSurrender: true,
  });
  assert.equal(result, "win");
});

test("a game without Riot's remake value still uses win or loss", async () => {
  const result = await resultFor({ win: false });
  assert.equal(result, "loss");
});
