/**
 * time.test.ts — automated checks for the time math.
 *
 * WHAT IS A TEST?
 * A tiny program that calls our code with known inputs and fails loudly if
 * the answer isn't what we expect. Run them all with:  npm test
 *
 * WHY BOTHER?
 *   - They prove the code works without needing API keys or the internet.
 *   - They protect against "I changed one thing and broke another": after
 *     any edit, run the tests and you know within a second.
 *   - Each test is a worked example of how a function behaves, so they
 *     double as documentation.
 *
 * We use Node's built-in test runner (node:test), so nothing to install.
 *   test("name", () => {...})  defines one check
 *   assert.equal(a, b)         fails unless a === b
 *   assert.deepEqual(a, b)     same, but compares objects field by field
 *   assert.throws(() => ...)   fails unless the code throws an error
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  formatOffset,
  msToSeconds,
  parseTimestamp,
  parseTwitchDuration,
  placeGameInVod,
  vodWindow,
} from "./time.ts";

test("parseTwitchDuration reads hours, minutes and seconds", () => {
  // 6*3600 + 26*60 + 14 = 23174. This exact string is from Twitch's docs.
  assert.equal(parseTwitchDuration("6h26m14s"), 23174);
});

test("parseTwitchDuration handles missing parts", () => {
  assert.equal(parseTwitchDuration("3m21s"), 201); // no hours
  assert.equal(parseTwitchDuration("45s"), 45); // seconds only
  assert.equal(parseTwitchDuration("2h"), 7200); // hours only
});

test("parseTwitchDuration rejects text it does not understand", () => {
  assert.throws(() => parseTwitchDuration(""));
  assert.throws(() => parseTwitchDuration("about an hour"));
  assert.throws(() => parseTwitchDuration("14s6h")); // wrong order
});

test("parseTimestamp converts UTC text to epoch milliseconds", () => {
  // Date.UTC builds the same moment from numbers (months count from 0,
  // so 10 = November). Two independent routes to one answer.
  assert.equal(parseTimestamp("2026-11-29T18:00:00Z"), Date.UTC(2026, 10, 29, 18, 0, 0));
  assert.throws(() => parseTimestamp("not a date"));
});

test("msToSeconds rounds down", () => {
  assert.equal(msToSeconds(1999), 1);
});

test("formatOffset writes Twitch-style positions", () => {
  assert.equal(formatOffset(3723), "1h2m3s");
  assert.equal(formatOffset(0), "0h0m0s");
  assert.equal(formatOffset(-50), "0h0m0s"); // never negative
});

// --- placeGameInVod: the core subtraction -------------------------------
// One shared VOD for the tests below: starts 18:00:00 UTC, lasts 2 hours.
const vod = vodWindow("2026-11-29T18:00:00Z", "2h");
const MINUTE_MS = 60 * 1000;

test("a game fully inside the VOD gets a plain offset", () => {
  // Starts 30 minutes in, lasts 25 minutes.
  const placement = placeGameInVod(vod, vod.startMs + 30 * MINUTE_MS, 25 * 60);
  assert.deepEqual(placement, {
    offsetSeconds: 1800,
    startedBeforeVod: false,
    cutOffByVodEnd: false,
  });
});

test("a game already running when the stream starts is clamped to 0", () => {
  // Started 10 minutes BEFORE the VOD, lasts 30, so 20 minutes are visible.
  const placement = placeGameInVod(vod, vod.startMs - 10 * MINUTE_MS, 30 * 60);
  assert.deepEqual(placement, {
    offsetSeconds: 0,
    startedBeforeVod: true,
    cutOffByVodEnd: false,
  });
});

test("a game that outlasts the VOD is flagged", () => {
  // Starts 10 minutes before the VOD ends, lasts 30.
  const placement = placeGameInVod(vod, vod.endMs - 10 * MINUTE_MS, 30 * 60);
  assert.equal(placement?.cutOffByVodEnd, true);
  assert.equal(placement?.offsetSeconds, 110 * 60);
});

test("games outside the VOD return null", () => {
  // Ended an hour before the stream began.
  assert.equal(placeGameInVod(vod, vod.startMs - 90 * MINUTE_MS, 30 * 60), null);
  // Started after the stream ended.
  assert.equal(placeGameInVod(vod, vod.endMs + MINUTE_MS, 30 * 60), null);
});

test("broadcast delay shifts the game later in the video", () => {
  // Same game as the first test, with a 3-minute (180s) stream delay.
  const placement = placeGameInVod(vod, vod.startMs + 30 * MINUTE_MS, 25 * 60, 180);
  assert.equal(placement?.offsetSeconds, 1800 + 180);
});
