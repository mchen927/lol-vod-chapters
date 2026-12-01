# LoL VOD Chapters

Find every League of Legends game inside a Twitch VOD, and the exact spot
in the video where each one starts.

This is Phase 1 of a larger project: a Chrome extension that adds a game
list to any League streamer's VOD. Phase 1 is a command-line script that
proves the core idea works before anything else gets built.

**Status:** code written and tested with fake API replies. Not yet run
against the real Twitch and Riot APIs. That first real run is your next
step.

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

1. Go to https://dev.twitch.tv/console and log in.
2. Click **Register Your Application**.
3. Name: anything. OAuth Redirect URL: `http://localhost`. Pick any
   category. If asked for a client type, choose **Confidential**.
4. Open the app you created. Copy the **Client ID**, then click
   **New Secret** and copy the **Client Secret**.

(Button names are from memory and may differ slightly. Twitch may also ask
you to turn on two-factor authentication first.)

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

     1. [0h0m0s   ] LOSS Viego (JUNGLE) vs Nidalee  7/2/9  Ranked Solo/Duo
        https://www.twitch.tv/videos/111?t=0h0m0s
        note: already in progress when the stream started
     2. [1h40m0s  ] WIN  Lee Sin (JUNGLE) vs Graves  7/2/9  Ranked Solo/Duo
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

### Findings (fill these in)

- Streamer tested:
- Links that landed correctly: _ of _
- Measured delay:
- Surprises:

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
