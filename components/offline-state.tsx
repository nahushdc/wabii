import { View, Text, Pressable, ActivityIndicator } from 'react-native';
import { Feather } from '@expo/vector-icons';

// One calm message for a whole screen that can't work without the server.
export function OfflineState({ body, onRetry, checking }: { body: string; onRetry: () => void; checking: boolean }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 38, paddingBottom: 150 }}>
      <View style={{
        width: 60, height: 60, borderRadius: 30, backgroundColor: '#ffffff', alignItems: 'center', justifyContent: 'center', marginBottom: 16,
        shadowColor: '#1c1917', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.06, shadowRadius: 6, elevation: 2,
      }}>
        <Feather name="wifi-off" size={26} color="#E85D2C" />
      </View>
      <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 19, color: '#1c1917', marginBottom: 8, textAlign: 'center' }}>
        You're offline
      </Text>
      <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 21, color: '#78716c', textAlign: 'center', marginBottom: 20 }}>
        {body}
      </Text>
      <Pressable
        onPress={onRetry}
        disabled={checking}
        accessibilityRole="button"
        style={{
          backgroundColor: '#ffffff', borderRadius: 16, paddingHorizontal: 20, paddingVertical: 10, minWidth: 110, alignItems: 'center',
          shadowColor: '#1c1917', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.08, shadowRadius: 5, elevation: 2,
        }}>
        {checking
          ? <ActivityIndicator size="small" color="#a8a29e" />
          : <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 13.5, color: '#1c1917' }}>Try again</Text>}
      </Pressable>
    </View>
  );
}
