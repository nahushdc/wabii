import { MOCK } from './api';

// Talks to the Google Apps Script in admin-dashboard/roadmap/Code.gs, which
// reads and writes the roadmap Google Sheet.

export const STATUSES = ['Feature requests', 'Under review', 'Planned', 'In progress', 'Launched'] as const;
export type Status = (typeof STATUSES)[number];

export const TAGS = ['Product', 'Marketing', 'Company Ops'] as const;
export type Tag = (typeof TAGS)[number];

export const PRIORITIES = ['P0', 'P1', 'P2'] as const;
export type Priority = (typeof PRIORITIES)[number];

export type Person = { id: string; name: string; email: string; added_at: string | null };
export type Feature = {
  id: string;
  title: string;
  status: Status;
  raw_status: string; // what's actually typed in the sheet, if it isn't one of the five
  tag?: Tag | ''; // '' = untagged; missing = the sheet's script predates tags
  priority?: Priority | ''; // '' = none; missing = the script predates priorities
  description: string;
  created_at: string | null;
  updated_at: string | null;
  people: Person[];
};
// `tags` and `priorities` are only sent by scripts new enough to save them.
export type RoadmapData = { statuses: Status[]; tags?: Tag[]; priorities?: Priority[]; features: Feature[] };

export type Connection = { url: string; key: string };

const STORE_KEY = 'wabii.roadmap.connection';

// Saved in this browser only. Wrapped in try/catch: storage can be blocked.
export function loadConnection(): Connection | null {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const c = raw ? JSON.parse(raw) : null;
    return c?.url && c?.key ? c : null;
  } catch {
    return null;
  }
}

export function saveConnection(c: Connection) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(c)); } catch { /* stays connected for this visit only */ }
}

export function clearConnection() {
  try { localStorage.removeItem(STORE_KEY); } catch { /* nothing saved */ }
}

export function checkScriptUrl(url: string): string | null {
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec\/?$/.test(url.trim())) {
    return 'Paste the web app URL from Deploy → Manage deployments. It starts with https://script.google.com/macros/s/ and ends with /exec.';
  }
  return null;
}

export class RoadmapError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

export async function callRoadmap<T>(conn: Connection | null, action: string, payload: Record<string, unknown> = {}): Promise<T> {
  if (MOCK) return (await import('./mock')).mockRoadmap(action, payload) as Promise<T>;
  if (!conn) throw new RoadmapError('not_connected', 'Connect the Google Sheet first.');

  let res: Response;
  try {
    // text/plain keeps this a "simple" request, so the browser doesn't send a
    // preflight that Apps Script can't answer.
    res = await fetch(conn.url.trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ key: conn.key.trim(), action, ...payload }),
    });
  } catch {
    // The browser reports every Google-side problem the same way: a sign-in
    // page (access not "Anyone"), an error page (code saved after deploying)
    // and a 404 (old URL) all come back without CORS headers. So list them.
    throw new RoadmapError('network', "Couldn't reach your Google Sheet script. In Apps Script, open Deploy → Manage deployments and check: the type is Web app, Who has access is Anyone, and the latest saved code is deployed (✎ → Version: New version). Also check the URL ends in /exec and you're online.");
  }

  let json: { ok?: boolean; data?: T; error?: string; code?: string } | null = null;
  try {
    json = await res.json();
  } catch {
    // Google answers with a sign-in page when the deployment isn't public.
    throw new RoadmapError('bad_response', 'The script didn’t answer. In Apps Script, check the deployment is a Web app with “Who has access: Anyone”, then copy its URL again.');
  }
  if (!json?.ok) throw new RoadmapError(json?.code ?? 'error', json?.error ?? 'The sheet returned an error.');
  return json.data as T;
}
