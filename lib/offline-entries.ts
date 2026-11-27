import * as FileSystem from 'expo-file-system/legacy';
import { supabase } from '@/lib/supabase';
import { getRememberedUserId, readStoredSession, rememberUserId } from '@/lib/offline-session';
import { isOnline } from '@/lib/connectivity';

// Offline-first journaling. A new entry is written to a small JSON file on the
// phone first and uploaded in the background, so saving never depends on a
// connection and nothing typed is lost. Recent entries are also cached so
// Home and the entry page still work with no signal.

const DIR = FileSystem.documentDirectory;
const PENDING_PATH = `${DIR}pending-entries.json`;
const DRAFT_PATH = `${DIR}entry-draft.json`;
const CACHE_PATH = `${DIR}entries-cache.json`;
const EDIT_DRAFTS_PATH = `${DIR}entry-edit-drafts.json`;
const CACHE_LIMIT = 300;

// `core` and `mid` are set for feelings picked on the emotion wheel: where the
// word sits (ids from lib/emotions.ts), saved with the tag.
export type PendingTag = { name: string; category: string; core?: string; mid?: string };

function tagPayload(userId: string, tag: PendingTag) {
  return {
    user_id: userId,
    name: tag.name,
    category: tag.category,
    // Only sent when there is something to send, so ordinary tags never depend on the extra columns.
    ...(tag.core ? { core: tag.core } : {}),
    ...(tag.mid ? { mid: tag.mid } : {}),
  };
}

export type PendingEntry = {
  id: string;
  user_id: string;
  content: string;
  created_at: string;
  prompt_theme_id: string | null;
  tags: PendingTag[];
};

export type CachedEntry = { id: string; content: string; created_at: string };

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await FileSystem.readAsStringAsync(path)) as T;
  } catch {
    return fallback;
  }
}

async function writeJson(path: string, value: unknown) {
  await FileSystem.writeAsStringAsync(path, JSON.stringify(value));
}

// Read-modify-write on the pending file must not interleave.
let writeChain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeChain.then(fn, fn);
  writeChain = run.catch(() => {});
  return run;
}

// A client-made id lets an entry exist before the server has seen it, and
// makes a retried upload harmless (the server ignores a duplicate id).
export function newEntryId(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// Who is signed in, answered from what is saved on the phone. Asking supabase
// (getSession) would wait on a token renewal that stalls for ~25 seconds when
// offline, which would hold up saving an entry.
export async function currentUserId(): Promise<string | null> {
  const stored = await readStoredSession();
  if (stored?.user?.id) {
    rememberUserId(stored.user.id);
    return stored.user.id;
  }
  return getRememberedUserId();
}

// Saves a tag and returns its id. A wheel feeling carries core and mid; if the
// database doesn't have those columns yet the write fails, so it is retried
// as a plain tag rather than losing the feeling.
async function upsertTag(userId: string, tag: PendingTag): Promise<{ id: string } | null> {
  const attempt = (t: PendingTag) =>
    supabase.from('tags').upsert(tagPayload(userId, t), { onConflict: 'user_id,name' }).select('id').single();
  let { data, error } = await attempt(tag);
  if ((error || !data) && (tag.core || tag.mid)) {
    ({ data, error } = await attempt({ name: tag.name, category: tag.category }));
  }
  return error || !data ? null : { id: data.id };
}

// ---------- Pending entries ----------

export async function getPendingEntries(): Promise<PendingEntry[]> {
  return readJson<PendingEntry[]>(PENDING_PATH, []);
}

export function queueEntry(entry: PendingEntry): Promise<void> {
  return serial(async () => {
    const pending = await getPendingEntries();
    await writeJson(PENDING_PATH, [...pending.filter(p => p.id !== entry.id), entry]);
  });
}

function removePending(id: string): Promise<void> {
  return serial(async () => {
    const pending = await getPendingEntries();
    await writeJson(PENDING_PATH, pending.filter(p => p.id !== id));
  });
}

// ---------- Sync ----------

type Listener = () => void;
const listeners = new Set<Listener>();
export function onEntriesSynced(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

let syncing: Promise<void> | null = null;

async function runSync() {
  const userId = await currentUserId();
  if (!userId) return;
  // Only this account's entries: someone else signing in on the same phone
  // must never upload another account's writing under their own name.
  const pending = (await getPendingEntries()).filter(p => p.user_id === userId);
  // Nothing waiting, or no connection: nothing to do (and nothing to stall on).
  if (pending.length === 0 || !(await isOnline())) return;
  let uploaded = false;

  for (const entry of pending) {
    const { error } = await supabase.from('journal_entries').upsert(
      {
        id: entry.id,
        user_id: userId,
        content: entry.content,
        created_at: entry.created_at,
        prompt_theme_id: entry.prompt_theme_id,
      },
      { onConflict: 'id', ignoreDuplicates: true }
    );
    if (error) break; // offline or the server is unhappy: keep it queued, retry later

    for (const tag of entry.tags) {
      const tagRow = await upsertTag(userId, tag);
      if (!tagRow) continue;
      await supabase.from('entry_tags').insert({ entry_id: entry.id, tag_id: tagRow.id });
    }

    supabase.functions
      .invoke('embed-entry', { body: { entry_id: entry.id, content: entry.content } })
      .catch(() => {});

    await removePending(entry.id);
    uploaded = true;
  }

  if (uploaded) listeners.forEach(l => l());
}

// Resolves when any upload that is running right now has finished.
export function waitForSync(): Promise<void> {
  return syncing ?? Promise.resolve();
}

// Whether this entry is still only on this phone, waiting to upload.
export async function isEntryPending(id: string): Promise<boolean> {
  return (await getPendingEntries()).some(p => p.id === id);
}

// Adds tags to an entry that was just saved. While the entry is still waiting
// to upload the tags join it in the queue and go up with it; once it is on the
// server they are written there. Returns false if they could not be saved.
export async function addTagsToEntry(entryId: string, tags: PendingTag[]): Promise<boolean> {
  if (tags.length === 0) return true;
  // An upload in flight would otherwise carry the entry up without these tags.
  await waitForSync();
  const queued = await serial(async () => {
    const pending = await getPendingEntries();
    const entry = pending.find(p => p.id === entryId);
    if (!entry) return false;
    const have = new Set(entry.tags.map(t => t.name.toLowerCase()));
    const merged = [...entry.tags, ...tags.filter(t => !have.has(t.name.toLowerCase()))];
    await writeJson(PENDING_PATH, pending.map(p => (p.id === entryId ? { ...p, tags: merged } : p)));
    return true;
  });
  if (queued) return true;

  if (!(await isOnline())) return false;
  const userId = await currentUserId();
  if (!userId) return false;
  let ok = true;
  for (const tag of tags) {
    const tagRow = await upsertTag(userId, tag);
    if (!tagRow) { ok = false; continue; }
    const { error } = await supabase.from('entry_tags').insert({ entry_id: entryId, tag_id: tagRow.id });
    if (error && error.code !== '23505') ok = false; // already attached is fine
  }
  return ok;
}

// One upload run at a time; callers can fire this freely.
export function syncPendingEntries(): Promise<void> {
  purgeExpiredDraft().catch(() => {});
  if (!syncing) syncing = runSync().catch(() => {}).finally(() => { syncing = null; });
  return syncing;
}

// ---------- Draft ----------

// A draft left behind (say, by closing the app) is kept for two days from the
// last edit, then removed.
const DRAFT_LIFETIME_MS = 2 * 24 * 60 * 60 * 1000;

export async function saveDraft(content: string): Promise<void> {
  if (!content.trim()) {
    await FileSystem.deleteAsync(DRAFT_PATH, { idempotent: true }).catch(() => {});
    return;
  }
  await writeJson(DRAFT_PATH, { content, updated_at: new Date().toISOString() }).catch(() => {});
}

export type Draft = { content: string; savedAt: string };

export async function loadDraft(): Promise<Draft | null> {
  const draft = await readJson<{ content?: string; updated_at?: string }>(DRAFT_PATH, {});
  if (!draft.content?.trim()) return null;
  // A draft saved before timestamps existed starts its two days now.
  const savedAt = draft.updated_at ?? new Date().toISOString();
  if (Date.now() - new Date(savedAt).getTime() > DRAFT_LIFETIME_MS) {
    await FileSystem.deleteAsync(DRAFT_PATH, { idempotent: true }).catch(() => {});
    return null;
  }
  return { content: draft.content, savedAt };
}

// Runs whenever the app syncs (launch, foreground), so an expired draft is
// removed even if the writing screen is never opened again.
export async function purgeExpiredDraft(): Promise<void> {
  await loadDraft();
  await purgeExpiredEditDrafts();
}

export async function clearDraft(): Promise<void> {
  await FileSystem.deleteAsync(DRAFT_PATH, { idempotent: true }).catch(() => {});
}

// ---------- Drafts of edits to existing entries ----------

// Unsaved changes to an entry that is already saved, kept per entry the same
// way a new entry's draft is: written as you type, restored when you edit that
// entry again, removed when you save or discard, and dropped two days after the
// last edit.
type EditDrafts = Record<string, { content: string; updated_at: string }>;

function liveEditDrafts(all: EditDrafts): EditDrafts {
  const now = Date.now();
  const kept: EditDrafts = {};
  for (const [id, d] of Object.entries(all)) {
    if (d?.content?.trim() && now - Date.parse(d.updated_at) <= DRAFT_LIFETIME_MS) kept[id] = d;
  }
  return kept;
}

// `original` is the entry as saved: a draft identical to it is not a draft.
export function saveEditDraft(entryId: string, content: string, original: string): Promise<void> {
  return serial(async () => {
    const all = liveEditDrafts(await readJson<EditDrafts>(EDIT_DRAFTS_PATH, {}));
    if (!content.trim() || content === original) delete all[entryId];
    else all[entryId] = { content, updated_at: new Date().toISOString() };
    await writeJson(EDIT_DRAFTS_PATH, all).catch(() => {});
  });
}

export async function loadEditDraft(entryId: string, original: string): Promise<Draft | null> {
  const all = liveEditDrafts(await readJson<EditDrafts>(EDIT_DRAFTS_PATH, {}));
  const d = all[entryId];
  if (!d || d.content === original) return null;
  return { content: d.content, savedAt: d.updated_at };
}

export function clearEditDraft(entryId: string): Promise<void> {
  return serial(async () => {
    const all = liveEditDrafts(await readJson<EditDrafts>(EDIT_DRAFTS_PATH, {}));
    delete all[entryId];
    await writeJson(EDIT_DRAFTS_PATH, all).catch(() => {});
  });
}

async function purgeExpiredEditDrafts(): Promise<void> {
  await serial(async () => {
    const all = await readJson<EditDrafts>(EDIT_DRAFTS_PATH, {});
    const kept = liveEditDrafts(all);
    if (Object.keys(kept).length !== Object.keys(all).length) await writeJson(EDIT_DRAFTS_PATH, kept).catch(() => {});
  });
}

// ---------- Cache of recent entries ----------

export async function cacheEntries(entries: CachedEntry[]): Promise<void> {
  const userId = await currentUserId();
  if (!userId) return;
  await writeJson(CACHE_PATH, { user_id: userId, entries: entries.slice(0, CACHE_LIMIT) }).catch(() => {});
}

export async function loadCachedEntries(): Promise<CachedEntry[]> {
  const userId = await currentUserId();
  const cache = await readJson<{ user_id?: string; entries?: CachedEntry[] }>(CACHE_PATH, {});
  return userId && cache.user_id === userId ? cache.entries ?? [] : [];
}

// ---------- Feelings on an entry ----------

// The emotion tags an entry has, wherever it currently lives. Null if that
// can't be told (offline, and the entry has already uploaded).
export async function getEntryEmotionNames(entryId: string): Promise<string[] | null> {
  const waiting = (await getPendingEntries()).find(p => p.id === entryId);
  if (waiting) return waiting.tags.filter(t => t.category === 'emotion').map(t => t.name);
  if (!(await isOnline())) return null;
  const { data, error } = await supabase.from('entry_tags').select('tags(name, category)').eq('entry_id', entryId);
  if (error || !data) return null;
  // deno-lint-ignore no-explicit-any
  return data.map((row: any) => row.tags).filter((tag: any) => tag && tag.category === 'emotion').map((tag: any) => tag.name as string);
}

// Takes tags off an entry, the same two ways as adding them: from the queue
// while it is still waiting to upload, from the server once it has.
export async function removeTagsFromEntry(entryId: string, names: string[]): Promise<boolean> {
  if (names.length === 0) return true;
  await waitForSync();
  const gone = new Set(names.map(n => n.toLowerCase()));
  const queued = await serial(async () => {
    const pending = await getPendingEntries();
    const entry = pending.find(p => p.id === entryId);
    if (!entry) return false;
    await writeJson(PENDING_PATH, pending.map(p => (p.id === entryId ? { ...p, tags: p.tags.filter(t => !gone.has(t.name.toLowerCase())) } : p)));
    return true;
  });
  if (queued) return true;

  if (!(await isOnline())) return false;
  const userId = await currentUserId();
  if (!userId) return false;
  const { data: rows, error } = await supabase.from('tags').select('id').eq('user_id', userId).in('name', names);
  if (error) return false;
  const ids = (rows ?? []).map(r => r.id);
  if (ids.length === 0) return true;
  const { error: deleteError } = await supabase.from('entry_tags').delete().eq('entry_id', entryId).in('tag_id', ids);
  return !deleteError;
}

// Deleting an account removes everything kept on the phone for it.
export async function clearLocalJournalData(): Promise<void> {
  await Promise.all([PENDING_PATH, DRAFT_PATH, CACHE_PATH, EDIT_DRAFTS_PATH].map(p =>
    FileSystem.deleteAsync(p, { idempotent: true }).catch(() => {})
  ));
}
