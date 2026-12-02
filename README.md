# LoL VOD Chapters

Find every League of Legends game inside a Twitch VOD, and the exact spot
in the video where each one starts.

This is Phase 1 of a larger project: a Chrome extension that adds a game
list to any League streamer's VOD. Phase 1 is a command-line script that
proves the core idea works before anything else gets built.

**Status:** works on the first real stream we tried. All 4 of the links we
checked opened in the right place (see [Findings](#findings)). So far,
that is one stream from one streamer.

## The idea in one line

    position in video = when the game started (Riot) - when the VOD started (Twitch)

Twitch knows when a stream started. Riot knows when each game started.
Subtract, and you know where in the video each game is.

## What you need

- **Node.js 22.18 or newer.** Check with `node --version`. If it is older
  or missing, install the current LTS from https://nodejs.org.
- **A Twitch account** (to register an app, free).
- **A Riot account** (to get a development API key, free).
- **A streamer to test with** whose Riot ID you know for certain. Start
  with someone who plays on one account and shows their name on stream.

## Setup

### 1. Get Twitch credentials

1. Verify your Twitch email and turn on two-factor authentication at
   https://www.twitch.tv/settings/security. Twitch requires both.
2. Go to https://dev.twitch.tv/console and log in. If it was already open,
   refresh the page.
3. Open the **Applications** tab and click **Register Your Application**.
4. Name: anything no other Twitch app is using. OAuth Redirect URL:
   `http://localhost`, then click **Add**. Pick a category. If asked for a
   client type, choose **Confidential**.
5. Complete the "I'm not a robot" check and click **Create**.
6. Under **Developer Applications**, click **Manage** next to your app.
   Copy the **Client ID**, then click **New Secret** and copy the secret.
   Making another secret later stops the old one from working.

(Checked against Twitch's guide on 2026-11-30:
https://dev.twitch.tv/docs/authentication/register-app/. The guide doesn't
say whether `http://localhost` is allowed and doesn't mention client types,
so those two details are still unverified.)

### 2. Get a Riot development key

1. Go to https://developer.riotgames.com and log in with your Riot account.
2. Your dashboard shows a **Development API Key** starting with `RGAPI-`.
   Generate or regenerate it and copy it.

This key stops working after 24 hours. When the script says Riot rejected
the key, come back here, regenerate, and update `.env`.

### 3. Create your `.env` file

In the project folder, copy `.env.example` to a new file named `.env` and
paste your three values after the `=` signs:

    TWITCH_CLIENT_ID=your-client-id
    TWITCH_CLIENT_SECRET=your-client-secret
    RIOT_API_KEY=RGAPI-your-key

`.env` is listed in `.gitignore`, so git will never upload it. Do not
share these values or paste them into a chat.

## Run it

Check the code works on your machine first (needs no keys):

    npm test

Then the real thing:

    npm run phase1 -- <twitchName> "<GameName#TAG>"

Options:

| Option | Meaning | Default |
| --- | --- | --- |
| `--routing=` | Riot region group: `americas`, `europe`, `asia`, `sea` | `americas` |
| `--vod=` | Which VOD: `0` is newest, `1` the one before | `0` |
| `--delay=` | The streamer's broadcast delay, in seconds | `0` |

Example output (from a run with fake data):

    Recent VODs for Streamer:
    -> --vod=0  2026-11-29T18:00:00Z  3h0m0s     Climbing

    2 game(s) in "Climbing":

     1. [0h0m0s   ] LOSS   Viego (JUNGLE) vs Nidalee  7/2/9  Ranked Solo/Duo
        https://www.twitch.tv/videos/111?t=0h0m0s
        note: already in progress when the stream started
     2. [1h40m0s  ] WIN    Lee Sin (JUNGLE) vs Graves  7/2/9  Ranked Solo/Duo
        https://www.twitch.tv/videos/111?t=1h40m0s

## The Phase 1 experiment

The script printing links is not the finish line. The point is to check
them by hand:

1. Open three or four of the links.
2. Does each land near the start of a game (loading screen or fountain)?
3. If every link lands the same amount too early, that gap is the
   streamer's broadcast delay. Rerun with `--delay=<seconds>`.
4. Write down what you found below. These notes become real material for
   the final README and for interviews.

### Findings

From a real run on 2026-11-30 (US Eastern time):

- **Streamer tested:** detderT (`detdert#wolf`, NA), using
  [one finished stream](https://www.twitch.tv/videos/2944562899) that
  started at 2026-11-29T18:59:57Z and lasted 15h51m30s.
- **Games found:** 23, all Ranked Solo/Duo. 22 were full games and 1 was a
  remake (see below).
- **Links that landed correctly:** 4 of 4 checked, by eye. They were games
  1, 7, 13 and 22, at 0h8m33s, 4h32m11s, 9h11m45s and 14h26m17s. The other
  19 links were not checked.
- **Measured delay:** not measured exactly. The 4 links looked right with
  `--delay=0`, so no delay setting was needed for this stream.
- **Surprises:**
  - Game 18 was a remake that lasted 80 seconds, but this run listed it
    as a `WIN`. On 2026-12-01, we compared all 23 games. Riot's
    `gameEndedInEarlySurrender` value was `true` only for the remake. It
    was `false` for the other 22, including 7 that ended in a surrender.
    The code now uses this value to show `REMAKE`. We ran it on the same
    stream again and compared all 23 games with the first run. Only game
    18 changed, from `WIN` to `REMAKE`. That makes 11 wins, 11 losses and
    1 remake.
  - We then checked the rule on 176 games in 10 streams, including the
    first one. We chose what to look for before seeing the results. The
    rule marked 4 games as remakes: game 18 and 3 that we hadn't used to
    make the rule. All 4 lasted 1m09s to 1m20s and had 0 to 3 kills in
    total. We watched the 3 new ones in the VODs, and all 3 were remakes.
    The other 172 games all lasted at least 5m23s. 62 of them ended in a
    surrender, and none were marked as remakes.
  - Two of those surrendered games, including game 16, ended before 15
    minutes (at 5m23s and 12m26s). In both, 4 of the 5 players on the
    losing team had `hadAfkTeammate: 1`, so they look like early
    surrenders after a player went AFK. These aren't remakes. Even though
    its name says "early surrender", `gameEndedInEarlySurrender` was
    `false` for all 10 players, so the script correctly shows a `LOSS`.
  - The remake rule still has limits. All 176 games came from one streamer
    on one account. We haven't seen the enemy team surrender early because
    of an AFK player, and Riot's docs don't clearly explain the value. The
    rule might not work for every game, so it's marked `UNVERIFIED` in the
    code.
  - Riot's match search seems to use when a game **ends**, not when it
    starts. On 2026-12-01, we tested 6 games from this stream. Each one
    was found only when the search included its end. Riot's docs don't
    say which time the search uses. Our search stopped when the VOD ended,
    so it could miss a game that was still going. It now searches for
    another 90 minutes. We ran the old and new versions on 10 finished
    streams and compared every detail of each game. Both found the same
    176 games, with no differences. None of those games were cut off at
    the end of a VOD, so we've only tested that case with fake data.
  - Some gaps between games are long. The script doesn't know why. The
    streamer may have been playing something else, for example.
  - A new Riot key was rejected at first (`401 Unknown apikey`), then
    worked a short time later. We didn't confirm why.

## If something goes wrong

| Message | Likely cause |
| --- | --- |
| `Missing environment variable ...` | `.env` is missing, misnamed, or a value is blank. |
| `Riot rejected the API key` | The development key expired. Regenerate it. |
| `No Riot account "..."` | Typo in the name or tag. The tag is the part after `#`. |
| `No Twitch channel named ...` | Use the name from the channel URL. |
| `HTTP 401 from https://id.twitch.tv...` | Wrong Twitch client ID or secret. |
| `No games found in that VOD` | Wrong account, wrong `--routing`, or no League that stream. |
| `SyntaxError` or `Unknown file extension ".ts"` | Node is older than 22.18. |

## Learn the code

- [`docs/01-concepts.md`](docs/01-concepts.md): the ideas behind the code
  (APIs, tokens, epoch time, async, testing), each explained from zero.
- [`docs/02-code-walkthrough.md`](docs/02-code-walkthrough.md): a guided
  tour of every file, in the order to read them.
- Every file in `src/` is commented line by line.

## Roadmap

1. **Phase 1 (now):** prove the matching works for one VOD.
2. **Phase 2:** backend with a database and a scheduled job.
3. **Phase 3:** the Chrome extension side panel.
4. **Phase 4:** any streamer, with crowdsourced and auto-verified accounts.
5. **Phase 5:** tests, production key, store listing, real users.
