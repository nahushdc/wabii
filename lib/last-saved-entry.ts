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
