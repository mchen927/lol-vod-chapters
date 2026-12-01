/**
 * http.ts — one small helper that every API call goes through.
 *
 * WHY A HELPER?
 * Node's built-in `fetch` does the bare minimum: it sends a request and
 * hands back a response. Three things it does NOT do, which we need on
 * every single call:
 *
 *   1. Treat "404 Not Found" or "401 Unauthorized" as errors. fetch only
 *      throws when the network itself fails. A 404 is a "successful"
 *      fetch as far as it's concerned.
 *   2. Tell us WHICH call failed and what the server said about it.
 *   3. Wait and retry when the server says "slow down" (status 429).
 *
 * Writing that once here means twitch.ts and riot.ts stay short and can't
 * forget any of it.
 */

/**
 * An error that remembers the HTTP status code.
 *
 * `extends Error` makes this a normal error (it can be thrown and caught)
 * with one extra field. Callers can then react to specific statuses, for
 * example treating 404 as "that player doesn't exist".
 */
export class HttpError extends Error {
  // Declared as plain fields rather than TypeScript's constructor
  // shorthand, because Node's "delete the types" mode can't run that
  // shorthand (see erasableSyntaxOnly in tsconfig.json).
  readonly status: number;
  readonly url: string;
  readonly body: string;

  constructor(status: number, url: string, body: string) {
    super(`HTTP ${status} from ${url}\n${body}`);
    this.name = "HttpError";
    this.status = status;
    this.url = url;
    this.body = body;
  }
}

/** Pauses for the given number of milliseconds. */
function sleep(ms: number): Promise<void> {
  // setTimeout is callback-based. Wrapping it in a Promise lets us write
  // `await sleep(1000)` in the middle of async code.
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** How many times we retry a rate-limited request before giving up. */
const MAX_RETRIES = 3;

/**
 * Sends a request and returns the response body parsed as JSON.
 *
 * The `<T>` is a TypeScript "generic": the caller says what shape it
 * expects back, e.g. fetchJson<TwitchUsersResponse>(...), and gets that
 * type. IMPORTANT: this is a promise from us to the compiler, not a check.
 * TypeScript types vanish at runtime, so if the API returns a different
 * shape nothing here will notice. The modules that call this validate the
 * few fields they depend on for that reason.
 *
 * `init` carries the method ("GET"/"POST"), headers and body. It is the
 * same options object the built-in fetch accepts.
 */
export async function fetchJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  // attempt 0 is the first try; attempts 1..MAX_RETRIES are retries.
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, init);

    // 429 = "Too Many Requests". APIs limit how fast one key may call
    // them. The polite response is to wait and try again, not to fail.
    if (response.status === 429 && attempt < MAX_RETRIES) {
      // Servers usually say how long to wait in a "Retry-After" header
      // (in seconds). If it's missing, fall back to waiting longer each
      // time: 1s, 2s, 4s. That pattern is called exponential backoff.
      const header = response.headers.get("retry-after");
      const headerSeconds = header === null ? NaN : Number(header);
      const waitSeconds = Number.isFinite(headerSeconds) ? headerSeconds : 2 ** attempt;

      console.warn(`Rate limited. Waiting ${waitSeconds}s before retrying...`);
      await sleep(waitSeconds * 1000);
      continue; // go around the loop and send the request again
    }

    // response.ok is true for any 2xx status (200, 201, ...).
    if (!response.ok) {
      // Read the body as text: error bodies often explain the problem
      // ("Unknown apikey", "Invalid OAuth token", ...).
      const body = await response.text();
      throw new HttpError(response.status, redactUrl(url), body);
    }

    // `as T` is the unchecked promise described in the comment above.
    return (await response.json()) as T;
  }
}

/**
 * Removes the query string from a URL before it goes into an error message.
 *
 * WHY? Error messages end up in terminals, logs and screenshots. Our Twitch
 * token request puts the client secret in the request BODY, not the URL,
 * so today nothing secret is in any URL. This is a seatbelt: if a secret
 * is ever added to a query string later, it still won't leak into logs.
 */
function redactUrl(url: string): string {
  const questionMark = url.indexOf("?");
  return questionMark === -1 ? url : `${url.slice(0, questionMark)}?<query hidden>`;
}
