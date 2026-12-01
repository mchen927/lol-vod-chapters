/**
 * phase1.ts — the command-line program you actually run.
 *
 * GOAL OF PHASE 1
 * Prove the whole idea with one streamer and one VOD: print every game in
 * the VOD with a link that jumps to it. Then YOU click the links and see
 * whether each one really lands at the start of a game. If it does, the
 * project works and everything later is ordinary app building.
 *
 * HOW TO RUN
 *   npm run phase1 -- <twitchName> "<GameName#TAG>" [options]
 *
 * (The lone "--" tells npm "everything after this is for the script".)
 *
 * OPTIONS
 *   --routing=americas   Riot region group: americas | europe | asia | sea
 *   --vod=0              Which VOD: 0 = newest, 1 = the one before, ...
 *   --delay=0            Streamer's broadcast delay in seconds
 *
 * EXAMPLE
 *   npm run phase1 -- somestreamer "Some Name#NA1" --vod=1 --delay=180
 *
 * This file only does three jobs: read input, call the other modules in
 * order, print output. All real logic lives in the modules it imports.
 */

import { loadConfig } from "./config.ts";
import { findGamesInVod } from "./pipeline.ts";
import type { GameChapter } from "./pipeline.ts";
import { getAccountByRiotId, RIOT_ROUTINGS } from "./riot.ts";
import type { RiotRouting } from "./riot.ts";
import { formatOffset } from "./time.ts";
import { getAppAccessToken, getArchiveVods, getUserByLogin } from "./twitch.ts";

/** The command line, parsed into a tidy object. */
interface CliArgs {
  twitchLogin: string;
  gameName: string;
  tagLine: string;
  routing: RiotRouting;
  vodIndex: number;
  delaySeconds: number;
}

const USAGE =
  'Usage: npm run phase1 -- <twitchName> "<GameName#TAG>" ' +
  "[--routing=americas] [--vod=0] [--delay=0]";

/**
 * Turns the raw argument list into CliArgs, or throws with a usage hint.
 *
 * `argv` is what the user typed after the script name, already split on
 * spaces by the shell, e.g. ["somestreamer", "Some Name#NA1", "--vod=1"].
 * It is exported so a test could call it without launching a process.
 */
export function parseArgs(argv: string[]): CliArgs {
  // Split into "--name=value" options and plain positional words.
  const options = new Map<string, string>();
  const positional: string[] = [];

  for (const arg of argv) {
    if (arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      if (equals === -1) {
        throw new Error(`Option "${arg}" needs a value, like --vod=1.\n${USAGE}`);
      }
      options.set(arg.slice(2, equals), arg.slice(equals + 1));
    } else {
      positional.push(arg);
    }
  }

  const [twitchLogin, riotId] = positional;
  if (twitchLogin === undefined || riotId === undefined) {
    throw new Error(USAGE);
  }

  // A Riot ID is "GameName#TAG". Split on the LAST "#", because the tag
  // never contains one.
  const hash = riotId.lastIndexOf("#");
  if (hash <= 0 || hash === riotId.length - 1) {
    throw new Error(`Riot ID must look like "GameName#TAG", got "${riotId}".`);
  }

  // Check the routing against the allowed list. The `as` cast alone would
  // accept any text; the includes() check is what makes it safe.
  const routing = (options.get("routing") ?? "americas") as RiotRouting;
  if (!RIOT_ROUTINGS.includes(routing)) {
    throw new Error(`--routing must be one of: ${RIOT_ROUTINGS.join(", ")}`);
  }

  const vodIndex = Number(options.get("vod") ?? "0");
  if (!Number.isInteger(vodIndex) || vodIndex < 0) {
    throw new Error("--vod must be a whole number, 0 or higher.");
  }

  const delaySeconds = Number(options.get("delay") ?? "0");
  if (!Number.isFinite(delaySeconds)) {
    throw new Error("--delay must be a number of seconds.");
  }

  return {
    twitchLogin,
    gameName: riotId.slice(0, hash),
    tagLine: riotId.slice(hash + 1),
    routing,
    vodIndex,
    delaySeconds,
  };
}

/** Prints one game as a small block of text. */
function printChapter(index: number, chapter: GameChapter): void {
  // Show "win" as "WIN", and so on. "REMAKE" is the longest word, with 6
  // letters. padEnd(6) adds spaces to the others so the columns line up.
  const result = chapter.result.toUpperCase().padEnd(6);
  const role = chapter.role === "" ? "no role" : chapter.role;
  const versus = chapter.opponentChampion === null ? "" : ` vs ${chapter.opponentChampion}`;
  const kda = `${chapter.kills}/${chapter.deaths}/${chapter.assists}`;

  // Notes that explain a timestamp you should NOT expect to be exact.
  const notes: string[] = [];
  if (chapter.startedBeforeVod) notes.push("already in progress when the stream started");
  if (chapter.cutOffByVodEnd) notes.push("VOD ends before the game does");

  console.log(
    `${String(index + 1).padStart(2)}. [${formatOffset(chapter.offsetSeconds).padEnd(9)}] ` +
      `${result} ${chapter.champion} (${role})${versus}  ${kda}  ${chapter.queue}`,
  );
  console.log(`    ${chapter.url}`);
  if (notes.length > 0) {
    console.log(`    note: ${notes.join("; ")}`);
  }
}

/** The program itself, top to bottom. */
async function main(): Promise<void> {
  // process.argv = ["node", "src/phase1.ts", ...what the user typed].
  // slice(2) drops the first two so only the user's arguments remain.
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();

  // --- Twitch side -------------------------------------------------------
  console.log("Getting a Twitch app token...");
  const accessToken = await getAppAccessToken(
    config.twitchClientId,
    config.twitchClientSecret,
  );
  const auth = { clientId: config.twitchClientId, accessToken };

  const streamer = await getUserByLogin(auth, args.twitchLogin);
  const vods = await getArchiveVods(auth, streamer.id);

  if (vods.length === 0) {
    // Not a bug: Twitch deletes past broadcasts after a while, and some
    // streamers turn saving off entirely.
    console.log(`${streamer.display_name} has no saved past broadcasts right now.`);
    return;
  }

  console.log(`\nRecent VODs for ${streamer.display_name}:`);
  vods.forEach((v, i) => {
    const marker = i === args.vodIndex ? "->" : "  ";
    console.log(`${marker} --vod=${i}  ${v.created_at}  ${v.duration.padEnd(9)}  ${v.title}`);
  });

  const vod = vods[args.vodIndex];
  if (vod === undefined) {
    throw new Error(`--vod=${args.vodIndex} is out of range (0 to ${vods.length - 1}).`);
  }

  // --- Riot side ---------------------------------------------------------
  console.log(`\nLooking up ${args.gameName}#${args.tagLine}...`);
  const account = await getAccountByRiotId(config.riotApiKey, args.gameName, args.tagLine);

  console.log("Finding games inside the VOD...\n");
  const chapters = await findGamesInVod({
    riotApiKey: config.riotApiKey,
    routing: args.routing,
    puuid: account.puuid,
    vod,
    delaySeconds: args.delaySeconds,
  });

  // --- Output ------------------------------------------------------------
  if (chapters.length === 0) {
    console.log("No games found in that VOD. Things to check:");
    console.log("  - Is this the account they were playing on? Streamers often have several.");
    console.log("  - Is --routing right for their server?");
    console.log("  - Did they play League during this stream at all?");
    return;
  }

  console.log(`${chapters.length} game(s) in "${vod.title}":\n`);
  chapters.forEach((chapter, i) => printChapter(i, chapter));

  console.log(
    "\nNow open a few links. If each lands a consistent amount BEFORE the game\n" +
      "starts, that gap is the streamer's delay: rerun with --delay=<seconds>.",
  );
}

// Run main() only when this file is the program being run, not when a test
// imports it to reach parseArgs. import.meta.main is true in the first case.
if (import.meta.main) {
  main().catch((error: unknown) => {
    // One place that turns any failure into a readable message and a
    // non-zero exit code (the convention for "this program failed").
    console.error(`\nError: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
