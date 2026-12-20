import { useSyncExternalStore } from "react";

const MINUTE_MS = 60_000;
// Server render and hydration share one fixed instant, so time-derived output
// cannot mismatch; the browser switches to the live minute right after.
const SERVER_NOW = new Date("2026-01-07T00:00:00.000Z");

let cachedMinute = -1;
let cachedNow = SERVER_NOW;

function getNow() {
  const minute = Math.floor(Date.now() / MINUTE_MS);
  if (minute !== cachedMinute) {
    cachedMinute = minute;
    cachedNow = new Date(minute * MINUTE_MS);
  }
  return cachedNow;
}

function subscribe(onChange: () => void) {
  const timer = window.setInterval(onChange, MINUTE_MS);
  return () => window.clearInterval(timer);
}

const getServerNow = () => SERVER_NOW;

/** Current time rounded to the minute, hydration-safe. */
export function useMinuteClock() {
  return useSyncExternalStore(subscribe, getNow, getServerNow);
}
