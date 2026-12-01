/**
 * config.ts — reads secrets from the environment and checks they exist.
 *
 * WHAT IS "THE ENVIRONMENT"?
 * Every program is started with a set of named text values called
 * environment variables. They are the standard place to put secrets,
 * because they live OUTSIDE the code: the code can be shared on GitHub
 * while the keys stay on your machine.
 *
 * HOW DO OUR KEYS GET THERE?
 * You write them in a file named `.env`. The run command is
 *     node --env-file=.env src/phase1.ts
 * and the --env-file flag tells Node to load that file into
 * `process.env` before our code starts. `.env` is in .gitignore, so git
 * will never upload it.
 *
 * WHY CHECK HERE INSTEAD OF JUST USING process.env EVERYWHERE?
 * A missing key would otherwise surface much later as a confusing
 * "401 Unauthorized" from an API. Checking once at startup gives a clear
 * message that names the exact variable to fix. This idea is called
 * "fail fast".
 */

/** The three secrets this project needs. */
export interface Config {
  twitchClientId: string;
  twitchClientSecret: string;
  riotApiKey: string;
}

/**
 * Reads one variable, or throws a helpful error if it is missing or blank.
 * Returning `string` (never `undefined`) means the rest of the code doesn't
 * have to keep re-checking.
 */
function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    throw new Error(
      `Missing environment variable ${name}.\n` +
        `Copy .env.example to .env, fill in ${name}, and run again.`,
    );
  }
  return value.trim();
}

/** Loads and validates all configuration. Call once, at startup. */
export function loadConfig(): Config {
  return {
    twitchClientId: requireEnv("TWITCH_CLIENT_ID"),
    twitchClientSecret: requireEnv("TWITCH_CLIENT_SECRET"),
    riotApiKey: requireEnv("RIOT_API_KEY"),
  };
}
