# Code walkthrough

A guided tour of every file, in the order that makes them easiest to
understand. Open each file next to this page.

## The big picture

    phase1.ts  (reads your command, prints results)
        |
        +--> config.ts   (loads your keys)
        +--> twitch.ts   (streamer -> VOD list)        --+
        +--> riot.ts     (Riot ID -> account)          --+--> http.ts (all requests)
        +--> pipeline.ts (VOD + account -> chapters)   --+
                 |
                 +--> riot.ts  (matches in the VOD's window)
                 +--> time.ts  (where each game sits in the video)

Data flows like this:

1. Twitch name → Twitch user ID → list of VODs → pick one.
2. Riot ID → PUUID.
3. VOD's time window + PUUID → match IDs → match details.
4. Each match's start time − VOD's start time → position in the video.

## Reading order

### 1. `src/time.ts` — start here

The heart of the project, and it has no network code, so nothing
distracts from the logic.

- `parseTwitchDuration` turns `"6h26m14s"` into seconds. Read the regex
  comment slowly; it is the only regex in the project.
- `parseTimestamp` turns Twitch's date text into epoch milliseconds.
- `formatOffset` goes the other way, for building links.
- `vodWindow` combines the two into a start and end.
- `placeGameInVod` is **the core function**. Study the timeline drawing in
  its comment. It answers three things: does this game overlap the VOD,
  where does it start, and is it cut off at either end.

Then open `src/time.test.ts` beside it. Each test is a worked example.

**Try it:** change `Math.max(0, ...)` in `placeGameInVod` to just the raw
value, run `npm test`, and watch which test catches it. Then undo.

### 2. `src/http.ts`

The single doorway for every network call.

- `HttpError` is an error that also remembers the status code, so callers
  can tell a 404 from a 401.
- `fetchJson` sends the request, retries on 429, throws on other
  failures, and parses JSON.
- `redactUrl` keeps query strings out of error messages.

**Why it exists:** without it, the same ten lines of error handling would
be pasted into six functions, and one of them would eventually be wrong.

### 3. `src/config.ts`

Short. Reads the three keys and fails immediately with a clear message if
one is missing. The idea is **fail fast**: a problem should surface where
it is easy to understand, not three steps later as a mystery 401.

### 4. `src/twitch.ts`

Three functions, called in this order:

1. `getAppAccessToken`: the OAuth trade. Note the secret goes in the
   body, not the URL.
2. `getUserByLogin`: name → numeric ID. Note that "not found" comes back
   as an empty list with status 200, not as a 404.
3. `getArchiveVods`: the list of past broadcasts. `type=archive` matters
   because highlights are edited and their timeline isn't real time.

The `interface` blocks at the top describe only the fields we use. The
real replies have many more.

### 5. `src/riot.ts`

Same pattern, three functions:

1. `getAccountByRiotId`: `Name#TAG` → PUUID. Shows how to turn raw HTTP
   errors into advice a person can act on.
2. `getMatchIds`: match IDs in a time window. **Seconds**, not
   milliseconds. Riot seems to use when each match **ended** (UNVERIFIED).
3. `getMatch`: one match's details, plus a runtime check that the fields
   we do math on are really there.

Look for the comments marked UNVERIFIED. Being explicit about what you
know versus what you assume is a professional habit.

### 6. `src/pipeline.ts`

Where the two halves meet.

- `LOOKBACK_SECONDS`: why we start searching 90 minutes before the VOD.
  With a stream delay, a game that really ended before the VOD started
  can still show on stream.
- `LOOKAHEAD_SECONDS`: why we keep searching for 90 minutes after the VOD.
  Riot's search seems to use when a game ends, so stopping with the VOD
  would miss a game that's still going.
- `GameResult`: the three ways a game can end: win, loss or remake.
- `findLaneOpponent`: same role, other team.
- `gameResult`: chooses the result. It checks for a remake first, because
  Riot still sets `win` for remakes. An early surrender after someone
  goes AFK is still a win or loss. The comment explains the evidence for
  the rule and why it's marked UNVERIFIED.
- `matchToChapter`: one Riot match → one row for the game list.
- `findGamesInVod`: the recipe. Note the comment on why matches are
  fetched one at a time.

Then read `src/pipeline.test.ts` to see mocking in action. The second
half of the first test checks what we *sent*, not just what we got back.
`mockRiotByEndTime` is a more realistic fake that uses the search times.
Its test checks that we find a game that's still going when the VOD ends,
but leave out one that starts later. The last seven tests check each kind of result, including surrenders by
either team. They use the `resultFor` helper, so each test only has to
list the values it's checking.

### 7. `src/phase1.ts` — read last

The only file that touches the outside world on your behalf.

- `parseArgs` validates everything you typed.
- `printChapter` formats one game. It shows `WIN`, `LOSS` or `REMAKE`,
  and `padEnd(6)` keeps the columns lined up.
- `main` reads like a checklist of the data flow above.
- The last block runs `main` and turns any error into a readable message
  plus a failing exit code.

## The supporting files

| File | Purpose |
| --- | --- |
| `package.json` | Project name, the `npm run ...` shortcuts, dev tools. `"type": "module"` turns on modern `import` syntax. |
| `package-lock.json` | The exact version and checksum of every installed package. npm writes it, so don't edit it by hand, but do commit it. |
| `node_modules/` | The downloaded packages. Git ignores it, and `npm install` recreates it. |
| `tsconfig.json` | How strict the type checker is. Each option is commented. |
| `.env.example` | Template for your keys. Safe to share. |
| `.gitignore` | Files git must never upload. `.env` is the one that matters. |

## Questions to test yourself

If you can answer these, you understand Phase 1.

1. Why does `getMatchIds` divide by 1000 but `placeGameInVod` doesn't?
2. A game is still going when the VOD ends. Which constant helps us find
   it, and which function marks it as cut off? If a game was already going
   when the VOD started, how does that function avoid a negative position?
3. Why would `Promise.all` in `findGamesInVod` be faster, and why don't
   we use it?
4. If Riot renamed `gameStartTimestamp`, where would the error appear,
   and why not at the type level?
5. Why is `findGamesInVod` in its own file instead of inside `main`?
6. What does `--delay=180` change, and in which direction do timestamps
   move?

Answers are in the comments of the files named above.
