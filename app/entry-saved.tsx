import { useEffect, useRef } from 'react';
import { router } from 'expo-router';
import { getLastSavedEntry } from '@/lib/last-saved-entry';
import { EntryOverview } from '@/components/entry-overview';

// The screen right after saving: the same entry screen as for an older entry, opened on the entry just written.
export default function EntrySavedScreen() {
  const entry = useRef(getLastSavedEntry()).current;

  // Nothing to show without an entry just saved (say, after a restart).
  useEffect(() => { if (!entry) router.replace('/(tabs)'); }, [entry]);

  if (!entry) return null;
  return <EntryOverview entryId={entry.id} fromSave />;
}
