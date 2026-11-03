import { View, Text, Pressable } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { COLORS } from '@/constants/colors';

export type DictationNoticeKind = 'offline' | 'stopped' | 'mic' | 'unreachable' | 'other';

const COPY: Record<DictationNoticeKind, { title: string; body: string; icon: keyof typeof Feather.glyphMap }> = {
  offline: { title: 'Not connected to the internet', body: 'Retry or type instead', icon: 'refresh-cw' },
  stopped: { title: 'Dictation stopped', body: 'Tap to continue speaking', icon: 'mic' },
  mic: { title: 'Microphone is off', body: 'Allow it in Settings', icon: 'settings' },
  unreachable: { title: 'The mic is having a moment', body: 'Retry or type instead', icon: 'refresh-cw' },
  other: { title: "Dictation isn't available", body: 'Retry or type instead', icon: 'refresh-cw' },
};

// A pill that takes the place of the recording controls: dismiss on the left,
// what happened in the middle, the one thing that helps on the right.
export function DictationNotice({
  kind, onDismiss, onAction,
}: { kind: DictationNoticeKind; onDismiss: () => void; onAction: () => void }) {
  const { title, body, icon } = COPY[kind];
  return (
    <View
      accessibilityRole="alert"
      style={{
        width: '70%', minWidth: 240, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
        backgroundColor: '#ffffff', borderRadius: 30, paddingHorizontal: 12, paddingVertical: 11,
        shadowColor: '#1c1917', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.10, shadowRadius: 10, elevation: 3,
      }}>
      <Pressable
        onPress={onDismiss}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Dismiss"
        style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: '#FDE6DB', alignItems: 'center', justifyContent: 'center' }}>
        <Feather name="x" size={18} color={COLORS.primary} />
      </Pressable>
      <View style={{ flex: 1, alignItems: 'center', paddingHorizontal: 6 }}>
        <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 14.5, lineHeight: 18, color: COLORS.primary, textAlign: 'center' }}>{title}</Text>
        <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12, color: '#78716c', marginTop: 2, textAlign: 'center' }}>{body}</Text>
      </View>
      <Pressable
        onPress={onAction}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={body}
        style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: COLORS.primary, alignItems: 'center', justifyContent: 'center' }}>
        <Feather name={icon} size={18} color="#ffffff" />
      </Pressable>
    </View>
  );
}
