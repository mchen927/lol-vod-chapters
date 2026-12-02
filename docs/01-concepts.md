# Concepts behind the code

Read this before the code. Each section is one idea the project depends
on, where it shows up, and why it matters. Nothing here assumes you have
seen it before.

## 1. What an API is

An API is a way for one program to ask another program for data. A website
is built for humans: you get a page with buttons and pictures. An API is
built for code: you get just the data, in a predictable shape.

You ask by sending an **HTTP request** to a URL, the same thing a browser
does when you visit a page. The pieces of a request:

| Piece | What it is | Example in this project |
| --- | --- | --- |
| Method | What you want to do. `GET` reads, `POST` creates. | `GET` a list of videos |
| URL | Which thing you want. | `https://api.twitch.tv/helix/videos` |
| Query string | Options, after the `?`. | `?user_id=123&type=archive` |
| Headers | Extra info about the request, such as who you are. | `X-Riot-Token: RGAPI-...` |
| Body | Data you are sending (mostly for `POST`). | Our client ID and secret |

The reply has a **status code** and usually a body.

| Code | Meaning | What our code does |
| --- | --- | --- |
| 200 | OK | Uses the data |
| 401 / 403 | Not allowed (bad or expired key) | Tells you to fix the key |
| 404 | Doesn't exist | "No such account" |
| 429 | Too many requests | Waits, then retries |

Where: `src/http.ts` handles all of this in one place.

## 2. JSON

The reply body is text in a format called JSON. It looks like a
JavaScript object:

    { "id": "111", "duration": "6h26m14s", "type": "archive" }

`response.json()` turns that text into a real object you can use as
`video.duration`.

## 3. API keys, secrets and tokens

APIs need to know who is calling, to prevent abuse and enforce limits.

- **Riot** uses one **API key**. You send it in a header on every call.
- **Twitch** uses a two-step scheme called **OAuth**. You hold a
  **client ID** (public name of your app) and a **client secret**
  (its password). You trade those for a short-lived **access token**, and
  send the token on every call. The benefit: the long-lived secret is sent
  once, and the thing you send repeatedly expires on its own.

The specific trade we use is the **client credentials flow**, meant for a
server acting as itself. It suits us because we only read public data.

Where: `getAppAccessToken` in `src/twitch.ts`.

## 4. Environment variables and `.env`

Keys must never be written in code, because code gets shared. Instead
they go in **environment variables**: named values handed to a program
when it starts. We keep them in a file called `.env`, and Node loads it
with the `--env-file=.env` flag.

`.gitignore` lists `.env`, which tells git to pretend the file doesn't
exist. `.env.example` is the safe, empty template that does get shared.

Leaked keys are one of the most common real-world security mistakes.
Getting this habit right on day one is worth more than it looks.

Where: `src/config.ts`.

## 5. Epoch time, and seconds versus milliseconds

Computers store a moment as one number: how long since midnight UTC on
1 January 1970. That is **epoch time**. One number means no time zones
and easy subtraction, which is exactly what this project needs.

The trap is the unit. Some systems count **seconds**, others
**milliseconds** (1000 times bigger). Mix them and your answer is off by a
factor of 1000 with no error message.

This project meets both, sometimes from the same company:

| Value | Unit |
| --- | --- |
| Twitch `created_at` | Text: `2026-11-29T18:00:00Z` (the `Z` means UTC) |
| Twitch `duration` | Text: `6h26m14s` |
| Riot `startTime` / `endTime` (sent) | Seconds |
| Riot `gameStartTimestamp` (received) | Milliseconds |
| Riot `gameDuration` | Seconds |

Our rule: **inside the code everything is milliseconds; convert only at
the edges.**

Where: `src/time.ts`, with a cheat sheet at the top.

## 6. Async code: `async`, `await`, Promise

A network request takes a while. JavaScript doesn't freeze while waiting.
A function that starts slow work immediately returns a **Promise**: an
IOU for a value that will arrive later.

`await` means "pause this function until the IOU is paid, then give me
the value". A function that uses `await` must be marked `async`.

    const user = await getUserByLogin(auth, "somename");
    // this line runs only after Twitch has answered

Without `await` you would be holding the IOU, not the user.

Where: every function in `twitch.ts`, `riot.ts` and `pipeline.ts`.

## 7. TypeScript and types

TypeScript is JavaScript plus **types**: labels saying what shape a value
has.

    export interface TwitchVideo {
      id: string;
      duration: string;
    }

Now the editor autocompletes `video.duration`, and flags `video.lenght`
as a mistake before the code ever runs.

One limit to understand early: **types are erased before the code runs**.
They are a promise to the compiler, not a runtime check. If Riot sends
something unexpected, TypeScript won't notice. That is why `getMatch`
checks the important fields with real `if` statements.

`<T>` is a **generic**: a placeholder type. `fetchJson<TwitchUser>(...)`
means "I expect a `TwitchUser` back".

A **union type** lists the values that are allowed. `|` means "or":

    type GameResult = "win" | "loss" | "remake";

A game's result can be only one of these. With separate `win` and
`isRemake` values, a game could be marked as both. Choosing types that
don't allow impossible combinations helps prevent bugs.

A `?` after a field's name makes it **optional**, so it might be missing.
If you read a missing field, you get `undefined`. That's why `gameResult`
checks `gameEndedInEarlySurrender === true`: both `false` and `undefined`
mean "not marked as a remake".

This project runs `.ts` files directly. Modern Node does it by deleting
the type annotations and running what remains, so there is no build step.

## 8. Rate limits

APIs cap how fast one key may call them. Riot's development keys have
low caps. Going over gets a 429 reply.

Two defenses, both in the code:
1. **Don't burst.** `pipeline.ts` fetches matches one at a time.
2. **Back off.** `http.ts` waits and retries on a 429, using the server's
   `Retry-After` header when present.

Phase 2 adds a third: **caching**, meaning never ask twice for something
that can't change. A finished match never changes.

## 9. Riot's identifiers and routing

- **Riot ID:** what players see, `GameName#TAG`. Can be changed.
- **PUUID:** a permanent internal ID. Never changes. Always store this.
- **Match ID:** like `NA1_4873621950`. The prefix is the server.
- **Routing:** Riot runs separate API hosts per world region. Match data
  for a North American player lives on `americas.api.riotgames.com`.

## 10. Pure functions, and why the code is split up

A **pure function** depends only on its inputs and changes nothing
outside itself. `parseTwitchDuration("3m21s")` is always 201.

Pure functions are trivially testable. So the design puts as much logic
as possible into pure functions (`time.ts`) and keeps the messy parts
(network in `twitch.ts` and `riot.ts`, printing in `phase1.ts`) thin.

This is called **separation of concerns**, and it is a real answer to the
interview question "how did you structure it and why?".

## 11. Tests and mocking

A **test** calls your code with known inputs and fails if the result is
wrong. Run them with `npm test`.

Network code is harder to test because the real API is slow, changes
daily and needs keys. The fix is **mocking**: during a test, replace
`fetch` with a fake that returns prepared replies. The code under test
can't tell the difference.

When you fix a bug, it helps to **write the test first**:

1. **Red:** write a test for the correct behavior and watch it fail. This
   shows that the test can catch the bug.
2. **Green:** change the code until the test passes. Run the older tests
   too, to check that nothing else broke.

We fixed the remake bug this way. Tests still have a limit: they check
that the code follows our rule, not that the rule is right. Only real
data can tell us how Riot marks remakes.

Real data works best as a test when it's **data you didn't use to make
the rule**. We made the remake rule using one stream, so getting the
right answer for that stream doesn't tell us much. It's like checking how
well you know something by using questions you've already seen. The other
streams were a better test:

- **Decide what would prove you wrong before you look.** Otherwise, it's
  easy to explain away bad results. For the remake rule, that included a
  marked game that was long, or a very short game that wasn't marked.
- **Look for both kinds of mistakes.** One is calling a normal game a
  remake (a **false positive**). The other is missing a real remake (a
  **false negative**).
- **Check another source.** Riot's data and what happens in the VOD are
  separate sources, so it means more when they agree.

This makes us more confident, but it still isn't proof. All of the
streams came from the same streamer.

A fake can also be **too simple**. Our first fake Riot searches returned
the same games no matter what times we asked for, so they couldn't catch
a search that stopped too soon. `mockRiotByEndTime` uses the search
times, like the real search seems to. A mock is most useful when it
copies the parts of the real thing that could cause the bug.

Where: `src/time.test.ts` (plain tests), `src/pipeline.test.ts` (mocking).

## 12. Why stream delay matters

Many streamers broadcast a few minutes late so opponents can't watch
their screen live. If a game truly starts at 18:00:00 and the delay is 3
minutes, viewers see it start at 18:03:00, so it sits 3 minutes later in
the VOD than the plain subtraction says.

The delay can't be read from any API. You measure it by eye in Phase 1
and pass it with `--delay`. In Phase 2 it becomes a per-streamer setting.

## 13. Packages, version ranges and lockfiles

A **package** is code someone else published for others to use. `npm
install` reads `package.json` and downloads the packages it lists, plus
any packages those need. The extra ones are called **transitive
dependencies**. For example, we ask for `@types/node`, and it needs
`undici-types`.

Ours are all `devDependencies`: tools for checking the code, not code the
program needs when it runs. That is why `npm test` works before
`npm install`, but `npm run typecheck` does not.

`package.json` usually gives a **range** of versions. `^5.8.0` means
"5.8.0 or newer, but below 6.0.0". With only a range, two people could
install different versions and get different results.
`package-lock.json` fixes that by recording the exact version of every
package, plus a checksum (a fingerprint of the download) so npm can tell
if a file isn't the one it expected.

Commit the lockfile. Don't commit `node_modules/`, where the downloaded
packages live: it is large, and the lockfile is enough to recreate it.
