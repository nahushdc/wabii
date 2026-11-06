import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, Alert, useWindowDimensions } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeIn } from 'react-native-reanimated';
import { Feather } from '@expo/vector-icons';
import { supabase } from '@/lib/supabase';
import { posthog } from '@/lib/posthog';
import { isOnline } from '@/lib/connectivity';
import { getPendingEntries, isEntryPending, loadCachedEntries, syncPendingEntries, getEntryEmotionNames } from '@/lib/offline-entries';
import { getLastSavedEntry, getLoggedEmotions } from '@/lib/last-saved-entry';
import { EMOTION_CORES, pickForTagName } from '@/lib/emotions';
import { WarmBackground } from '@/components/warm-background';

const ORANGE = '#E85D2C';
const MAX_FEELINGS = 3; // per entry
const PREVIEW_LINES = 5;
// How long the screen waits to learn which step to suggest first before it
// just shows the usual order.
const CHECK_TIMEOUT_MS = 3000;

type Shown = { content: string; createdAt: string };

// What was written, with runs of blank lines squeezed so they don't use up the visible lines.
function openingOf(text: string) {
  return text.trim().replace(/\n{3,}/g, '\n\n');
}

function whenText(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `${day}, ${time}`;
}

// Whether this entry shows pain or something unresolved, so a conversation is
// worth suggesting first. Null when it can't be told, and the usual order is shown.
async function checkDepth(content: string): Promise<boolean | null> {
  try {
    const request = supabase.functions.invoke('entry-check', { body: { content } })
      .then(({ data, error }) => (error || typeof data?.deeper !== 'boolean' ? null : data.deeper as boolean));
    const timeout = new Promise<null>(resolve => setTimeout(() => resolve(null), CHECK_TIMEOUT_MS));
    return await Promise.race([request, timeout]);
  } catch {
    return null;
  }
}

// The entry as it is now: waiting on the phone, on the server, or in the copy kept for offline use.
async function loadEntry(id: string): Promise<Shown | null> {
  try {
    const waiting = (await getPendingEntries()).find(p => p.id === id);
    if (waiting) return { content: waiting.content, createdAt: waiting.created_at };
    const { data, error } = await supabase.from('journal_entries').select('content, created_at').eq('id', id).single();
    if (data) return { content: data.content, createdAt: data.created_at };
    if (error && error.code !== 'PGRST116') {
      const cached = (await loadCachedEntries()).find(c => c.id === id);
      if (cached) return { content: cached.content, createdAt: cached.created_at };
    }
  } catch {
    // fall through: nothing to show
  }
  return null;
}

function ActionButton({ kind, icon, title, subtitle, onPress, dimmed, busy }: {
  kind: 'primary' | 'secondary';
  icon: keyof typeof Feather.glyphMap;
  title: string;
  subtitle: string;
  onPress: () => void;
  dimmed?: boolean;
  busy?: boolean;
}) {
  const primary = kind === 'primary';
  // Visuals sit in a plain View via the children function — Pressable's `style`
  // function is dropped on device by NativeWind's interop.
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ disabled: !!dimmed }}>
      {({ pressed }) => (
        <View style={{
          flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 18, paddingHorizontal: 18, paddingVertical: 16, marginBottom: 12,
          backgroundColor: primary ? (pressed ? '#D3501F' : ORANGE) : (pressed ? '#faf6f0' : '#ffffff'),
          borderWidth: primary ? 0 : 1, borderColor: '#E8E0D7',
          opacity: dimmed ? 0.55 : 1,
        }}>
          {busy
            ? <ActivityIndicator color={primary ? '#ffffff' : ORANGE} />
            : <Feather name={icon} size={23} color={primary ? '#ffffff' : ORANGE} />}
          <View style={{ flex: 1 }}>
            <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 16, color: primary ? '#ffffff' : '#292524' }}>{title}</Text>
            <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12.5, marginTop: 2, color: primary ? '#FFE3D6' : '#78716c' }}>{subtitle}</Text>
          </View>
        </View>
      )}
    </Pressable>
  );
}

function ActionPlaceholder() {
  return <View style={{ height: 70, borderRadius: 18, backgroundColor: '#EBE3D6', marginBottom: 12 }} />;
}

// One screen for an entry: right after saving and when opening an older one.
// Shows the start of the entry, its feelings, and what to do next.
export function EntryOverview({ entryId, fromSave }: { entryId: string; fromSave: boolean }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();

  // Straight after saving, the entry is already in memory, so there is nothing to wait for.
  const seeded = useRef(fromSave ? getLastSavedEntry() : null);
  const [shown, setShown] = useState<Shown | null>(
    seeded.current && seeded.current.id === entryId ? { content: seeded.current.content, createdAt: seeded.current.createdAt } : null,
  );
  const [loaded, setLoaded] = useState(shown !== null); // false until the first look for the entry has finished

  const [online, setOnline] = useState(true);
  const [checked, setChecked] = useState(false); // whether the connection has been tested yet
  // undefined: not asked yet or waiting; true: suggest a conversation first; false or null: usual order
  const [deeper, setDeeper] = useState<boolean | null | undefined>(undefined);
  const askedForCheck = useRef(false);

  const [logged, setLogged] = useState<string[] | null>(null);

  const [opening, setOpening] = useState<'chat' | 'edit' | null>(null);
  const [notice, setNotice] = useState('');

  // Connection state, kept fresh while the screen is up.
  useFocusEffect(useCallback(() => {
    let alive = true;
    const check = () => {
      isOnline().then(value => { if (alive) { setOnline(value); setChecked(true); } });
    };
    check();
    const timer = setInterval(check, 5000);
    return () => { alive = false; clearInterval(timer); };
  }, []));

  // The entry and its feelings, looked at again each time the screen comes back
  // (from editing the text, or from the emotion wheel).
  useFocusEffect(useCallback(() => {
    let alive = true;
    // Feelings picked on the wheel are in memory at once; the stored list replaces them when it can be read.
    setLogged(getLoggedEmotions(entryId));
    loadEntry(entryId).then(found => {
      if (!alive) return;
      if (found) setShown(found);
      setLoaded(true);
    });
    getEntryEmotionNames(entryId).then(names => {
      if (alive && names) setLogged(names);
    });
    return () => { alive = false; };
  }, [entryId]));

  // Just saved: learn which step to suggest first, once there is a connection.
  useEffect(() => {
    if (!fromSave || !shown || !checked || !online || askedForCheck.current) return;
    askedForCheck.current = true;
    checkDepth(shown.content).then(setDeeper);
  }, [fromSave, shown, checked, online]);

  const goBack = () => {
    if (fromSave) router.replace('/(tabs)');
    else if (router.canGoBack()) router.back();
    else router.replace('/(tabs)');
  };

  if (!loaded) {
    return (
      <WarmBackground style={{ alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={ORANGE} />
      </WarmBackground>
    );
  }

  if (!shown) {
    return (
      <WarmBackground style={{ alignItems: 'center', justifyContent: 'center', gap: 16 }}>
        <Text style={{ fontFamily: 'Inter_400Regular', color: '#a8a29e' }}>Entry not found.</Text>
        <Pressable onPress={goBack} accessibilityRole="button" style={{ padding: 8 }}>
          <Text style={{ fontFamily: 'Inter_600SemiBold', color: '#57534e' }}>Go back</Text>
        </Pressable>
      </WarmBackground>
    );
  }

  const text = openingOf(shown.content);
  // Straight after saving, the buttons wait a moment for the answer when there is a
  // connection; offline, or on an older entry, there is nothing to wait for.
  const deciding = fromSave && (!checked || (online && deeper === undefined));
  const suggestDeeper = fromSave && online && deeper === true;

  // Chat and the editor read the entry from the server, so it has to have reached it first.
  async function openOnceUploaded(kind: 'chat' | 'edit') {
    if (opening) return;
    // The chat opens straight away and waits for the upload itself, showing the entry and a typing bubble.
    if (kind === 'chat' && online) {
      router.push(`/chat/${entryId}`);
      return;
    }
    if (!online) {
      setNotice(kind === 'edit' ? 'You can edit this once you are back online.' : '');
      return;
    }
    setOpening(kind);
    setNotice('');
    await syncPendingEntries();
    if (await isEntryPending(entryId)) {
      setOpening(null);
      setNotice('Still saving this entry. Try again in a moment.');
      return;
    }
    setOpening(null);
    router.push(kind === 'chat' ? `/chat/${entryId}` : `/entry-full/${entryId}?edit=1`);
  }

  function askToDelete() {
    Alert.alert('Delete entry', "This can't be undone.", [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive',
        onPress: async () => {
          if (!(await isOnline())) { setNotice('You can delete this once you are back online.'); return; }
          if (await isEntryPending(entryId)) { setNotice('Still saving this entry. Try again in a moment.'); return; }
          const { error } = await supabase.from('journal_entries').delete().eq('id', entryId);
          if (error) { setNotice("Couldn't delete this entry. Try again."); return; }
          posthog?.capture('journal_entry_deleted');
          router.replace('/(tabs)');
        },
      },
    ]);
  }

  const doneButton = (
    <Pressable onPress={goBack} accessibilityRole="button">
      {({ pressed }) => (
        <View style={{ alignItems: 'center', justifyContent: 'center', borderRadius: 18, paddingVertical: 17, borderWidth: 1, borderColor: '#D9CFC2', backgroundColor: pressed ? '#EFE7DA' : 'transparent' }}>
          <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 16, color: '#57534e' }}>Done</Text>
        </View>
      )}
    </Pressable>
  );

  const label = (value: string, style?: object) => (
    <Text style={[{ fontFamily: 'Inter_600SemiBold', fontSize: 11, letterSpacing: 1.1, textTransform: 'uppercase', color: '#8a7a6f' }, style]}>{value}</Text>
  );

  const diveDeeper = (
    <ActionButton
      kind={suggestDeeper ? 'primary' : 'secondary'}
      icon="message-circle"
      title="Dive deeper"
      subtitle={online ? 'Talk it through' : 'Needs the internet'}
      onPress={() => openOnceUploaded('chat')}
      dimmed={!online}
      busy={opening === 'chat'}
    />
  );

  const openWheel = () => {
    if ((logged?.length ?? 0) >= MAX_FEELINGS) { setNotice('You have named three feelings, the most an entry holds.'); return; }
    setNotice('');
    router.push(`/emotion-wheel?entryId=${entryId}`);
  };

  const chipColor = (name: string) => {
    const pick = pickForTagName(name);
    return EMOTION_CORES.find(c => c.id === pick?.coreId)?.color ?? '#E8E0D7';
  };

  // Feelings sit under the entry, above "What next?", as square tiles three to a row.
  const GAP = 10;
  const tile = (width - 48 - GAP * 2) / 3;
  const tiles = logged && logged.length > 0 ? (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: GAP, marginTop: 20 }}>
      {logged.map(name => (
        <View key={name} style={{ width: tile, height: tile, borderRadius: 18, backgroundColor: chipColor(name), padding: 10, justifyContent: 'flex-end' }}>
          <Text numberOfLines={/[\s-]/.test(name) ? 2 : 1} adjustsFontSizeToFit minimumFontScale={0.6} style={{ fontFamily: 'Inter_600SemiBold', fontSize: 16, lineHeight: 20, color: '#292524' }}>{name}</Text>
        </View>
      ))}
    </View>
  ) : null;

  // The usual button, always there. Once an entry holds three feelings it explains instead of opening the wheel.
  const logFeelings = (
    <ActionButton
      kind={fromSave && !suggestDeeper ? 'primary' : 'secondary'}
      icon="smile"
      title="Name your emotions"
      subtitle={online ? 'Tap on the emotion that feels closest to you now' : 'Saved now, synced later'}
      onPress={openWheel}
    />
  );

  return (
    <WarmBackground>
      {/* Top controls: back on the left, edit and delete on the right */}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 24, paddingTop: insets.top + 14, paddingBottom: 12 }}>
        <Pressable onPress={goBack} accessibilityLabel={fromSave ? 'Back to home' : 'Back'} style={{ padding: 4 }}>
          <Feather name="arrow-left" size={22} color="#78716c" />
        </Pressable>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
          <Pressable onPress={() => openOnceUploaded('edit')} accessibilityLabel="Edit this entry" style={{ padding: 4 }}>
            {opening === 'edit'
              ? <ActivityIndicator size="small" color="#78716c" />
              : <Feather name="edit-2" size={20} color="#78716c" />}
          </Pressable>
          <Pressable onPress={askToDelete} accessibilityLabel="Delete this entry" style={{ padding: 4 }}>
            <Feather name="trash-2" size={20} color="#ef4444" />
          </Pressable>
        </View>
      </View>

      <View style={{ flex: 1 }}>
        {/* Top half: when it was written, the start of what was written, and the feelings */}
        <View style={{ flex: 1, paddingHorizontal: 24, paddingTop: 12 }}>
          {!!whenText(shown.createdAt) && label(whenText(shown.createdAt), { marginBottom: 10, textTransform: 'none', letterSpacing: 0.3, fontSize: 12 })}
          <Pressable onPress={() => router.push(`/entry-full/${entryId}`)} accessibilityRole="button" accessibilityLabel="Read the whole entry" accessibilityHint="Opens the full text">
            <Text numberOfLines={PREVIEW_LINES} ellipsizeMode="tail" style={{ fontFamily: 'Inter_400Regular', fontSize: 19, lineHeight: 30, color: '#292524' }}>{text}</Text>
          </Pressable>
          {tiles}
        </View>

        {/* Bottom half: the choices */}
        <View style={{ flex: 1, paddingHorizontal: 24, justifyContent: 'flex-end', paddingBottom: insets.bottom + 24 }}>
          {label('What next?', { marginBottom: 12 })}
          {deciding ? (
            <>
              <ActionPlaceholder />
              <ActionPlaceholder />
            </>
          ) : (
            <Animated.View entering={FadeIn.duration(160)}>
              {suggestDeeper ? <>{diveDeeper}{logFeelings}</> : <>{logFeelings}{diveDeeper}</>}
            </Animated.View>
          )}
          {!!notice && (
            <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12.5, color: '#C2410C', marginTop: -4, marginBottom: 10 }}>{notice}</Text>
          )}
          {doneButton}
        </View>
      </View>
    </WarmBackground>
  );
}
