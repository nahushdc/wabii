import * as SecureStore from 'expo-secure-store';

// Test switches for the app's owner, to try offline behaviour without waiting
// for a real outage or for a sign-in to expire. Nothing here can affect
// anyone else's phone: the switches only live on this device, and the screen
// that shows them is only visible on the owner's account.

export const DEV_TOOLS_EMAIL = 'nahushdc@gmail.com';

const OFFLINE_KEY = 'wabii_dev_pretend_offline';

let pretendOffline: boolean | null = null; // read from storage once, then kept here
let loading: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

async function load(): Promise<boolean> {
  if (pretendOffline !== null) return pretendOffline;
  if (!loading) {
    loading = (async () => {
      try {
        pretendOffline = (await SecureStore.getItemAsync(OFFLINE_KEY)) === '1';
      } catch {
        pretendOffline = false;
      }
      return pretendOffline;
    })();
  }
  return loading;
}

export function isPretendingOffline(): Promise<boolean> {
  return load();
}

export function onDevToolsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Stays on across app restarts, so a cold start offline can be tested.
export async function setPretendOffline(on: boolean): Promise<void> {
  pretendOffline = on;
  try {
    if (on) await SecureStore.setItemAsync(OFFLINE_KEY, '1');
    else await SecureStore.deleteItemAsync(OFFLINE_KEY);
  } catch {
    // The in-memory value still applies for this launch.
  }
  listeners.forEach(l => l());
}

// Called on sign-out so a forgotten switch can't follow someone to the next login.
export function resetDevTools(): Promise<void> {
  return setPretendOffline(false);
}

// While the switch is on, every request the app makes through supabase fails
// the way it does with no connection (the same error a real outage gives).
export const devFetch: typeof fetch = async (input, init) => {
  if (await load()) throw new TypeError('Network request failed');
  return fetch(input, init);
};

// Marks the saved sign-in as expired two hours ago, as if the app had been
// left alone that long. The refresh token is untouched, so going back online
// signs the account straight back in.
export async function expireSavedSession(supabaseUrl: string): Promise<'expired' | 'none'> {
  const key = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
  const raw = await SecureStore.getItemAsync(key);
  if (!raw) return 'none';
  const session = JSON.parse(raw);
  session.expires_at = Math.floor(Date.now() / 1000) - 2 * 60 * 60;
  await SecureStore.setItemAsync(key, JSON.stringify(session));
  return 'expired';
}
