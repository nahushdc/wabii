import { View, Text, Pressable } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { COLORS } from '@/constants/colors';

// "today, 3:20 pm" / "yesterday, 9:14 pm" / "Mon, 9:14 pm"
function draftLabel(iso: string) {
  const when = new Date(iso);
  const time = when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOfDay(new Date()) - startOfDay(when)) / 86400000);
  const day = days <= 0 ? 'today' : days === 1 ? 'yesterday' : when.toLocaleDateString('en-US', { weekday: 'short' });
  return `${day}, ${time}`;
}

const card = {
  marginHorizontal: 24, marginTop: 8, flexDirection: 'row' as const, alignItems: 'center' as const, gap: 8,
  backgroundColor: '#ffffff', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8,
  shadowColor: '#1c1917', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.06, shadowRadius: 5, elevation: 2,
};

// The note above the writing area when a saved draft was restored, with the
// one-tap way to drop it and an undo. Shared by a new entry ("Start fresh") and
// an edit ("Discard edits"); the caller decides which state shows.
export function DraftBanner({
  savedAt, cleared, actionLabel = 'Start fresh', clearedText = 'Draft cleared', onStartFresh, onUndo,
}: {
  savedAt: string | null;
  cleared: boolean;
  actionLabel?: string;
  clearedText?: string;
  onStartFresh: () => void;
  onUndo: () => void;
}) {
  if (savedAt) {
    return (
      <View style={card}>
        <Feather name="edit-2" size={14} color={COLORS.primary} />
        <Text style={{ flex: 1, fontFamily: 'Inter_400Regular', fontSize: 12.5, color: '#57534e' }}>
          Draft from {draftLabel(savedAt)}
        </Text>
        <Pressable onPress={onStartFresh} hitSlop={8}>
          <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 12.5, color: COLORS.primary }}>{actionLabel}</Text>
        </Pressable>
      </View>
    );
  }
  if (cleared) {
    return (
      <View style={card}>
        <Text style={{ flex: 1, fontFamily: 'Inter_400Regular', fontSize: 12.5, color: '#57534e' }}>{clearedText}</Text>
        <Pressable onPress={onUndo} hitSlop={8}>
          <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 12.5, color: COLORS.primary }}>Undo</Text>
        </Pressable>
      </View>
    );
  }
  return null;
}
