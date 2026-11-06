import { useLocalSearchParams } from 'expo-router';
import { EntryOverview } from '@/components/entry-overview';

// An older entry, opened from the journal, search or a pursuit: the same screen as right after saving.
export default function EntryScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <EntryOverview entryId={id} fromSave={false} />;
}
