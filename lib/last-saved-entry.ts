// The entry that was just saved, handed to the screen shown right after saving.
// Kept in memory only: the screen is for the moment after saving, so there is
// nothing to restore if the app restarts.

export type LastSavedEntry = { id: string; content: string; createdAt: string };

let last: LastSavedEntry | null = null;

export function setLastSavedEntry(entry: LastSavedEntry) {
  last = entry;
}

export function getLastSavedEntry(): LastSavedEntry | null {
  return last;
}

// Feelings logged for an entry on the emotion wheel, so the screen after saving
// can show them when the wheel closes. Memory only, like the entry above.
const logged = new Map<string, string[]>();

export function setLoggedEmotions(entryId: string, names: string[]) {
  if (names.length === 0) logged.delete(entryId);
  else logged.set(entryId, names);
}

export function getLoggedEmotions(entryId: string): string[] | null {
  return logged.get(entryId) ?? null;
}
