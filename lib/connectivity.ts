import { devFetch } from '@/lib/dev-tools';

// Is the server reachable right now? Asked before any request that would
// otherwise stall: with an expired sign-in and no connection, supabase keeps
// retrying to renew it for about 25 seconds before giving up, and every
// request waits behind that. A quick check lets the app skip the server and
// work from what is on the phone.

const PROBE_TIMEOUT_MS = 2500;
const FRESH_FOR_MS = 5000;

let last: { at: number; online: boolean } | null = null;
let inFlight: Promise<boolean> | null = null;

// `force` skips the saved answer, for when someone taps "Try again".
export function isOnline(force = false): Promise<boolean> {
  if (!force && last && Date.now() - last.at < FRESH_FOR_MS) return Promise.resolve(last.online);
  if (inFlight) return inFlight;
  inFlight = probe().finally(() => { inFlight = null; });
  return inFlight;
}

async function probe(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  let online = false;
  try {
    // Any answer at all, even an error, means the server can be reached.
    await devFetch(`${process.env.EXPO_PUBLIC_SUPABASE_URL}/auth/v1/health`, {
      headers: { apikey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY! },
      signal: controller.signal,
    });
    online = true;
  } catch {
    online = false;
  } finally {
    clearTimeout(timer);
  }
  last = { at: Date.now(), online };
  return online;
}
