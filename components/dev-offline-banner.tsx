import { useEffect, useState } from 'react';
import { Pressable, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { isPretendingOffline, onDevToolsChange, setPretendOffline } from '@/lib/dev-tools';

// Always visible while "pretend offline" is on, so it can't be left on by
// accident and mistaken for a broken app. Tap it to turn it off.
export function DevOfflineBanner() {
  const insets = useSafeAreaInsets();
  const [on, setOn] = useState(false);

  useEffect(() => {
    isPretendingOffline().then(setOn);
    return onDevToolsChange(() => { isPretendingOffline().then(setOn); });
  }, []);

  if (!on) return null;
  return (
    <Pressable
      onPress={() => setPretendOffline(false)}
      accessibilityLabel="Pretend offline is on. Tap to turn it off."
      style={{
        position: 'absolute', top: insets.top, alignSelf: 'center', zIndex: 70,
        backgroundColor: '#E85D2C', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 3,
      }}>
      <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 11, color: '#ffffff' }}>
        Pretending offline · tap to turn off
      </Text>
    </Pressable>
  );
}
