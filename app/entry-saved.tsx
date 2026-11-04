import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, ScrollView, Pressable, TextInput, ActivityIndicator } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeIn } from 'react-native-reanimated';
import { Feather } from '@expo/vector-icons';
import { supabase } from '@/lib/supabase';
import { isOnline } from '@/lib/connectivity';
import { addTagsToEntry, isEntryPending, syncPendingEntries } from '@/lib/offline-entries';
import { getLastSavedEntry } from '@/lib/last-saved-entry';
import { PRESET_TAGS } from '@/lib/preset-tags';
import { WarmBackground } from '@/components/warm-background';

const ORANGE = '#E85D2C';
// How long the screen waits to learn which step to suggest first before it
// just shows the usual order.
const CHECK_TIMEOUT_MS = 3000;

// The start of what was written, with runs of blank lines squeezed so they
// don't use up the visible lines.
function openingOf(text: string) {
  return text.trim().replace(/\n{3,}/g, '\n\n');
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

export default function EntrySavedScreen() {
  const insets = useSafeAreaInsets();
  const entry = useRef(getLastSavedEntry()).current;

  const [online, setOnline] = useState(true);
  const [checked, setChecked] = useState(false); // whether the connection has been tested yet
  // undefined: not asked yet or waiting; true: suggest a conversation first; false or null: usual order
  const [deeper, setDeeper] = useState<boolean | null | undefined>(undefined);
  const askedForCheck = useRef(false);

  const [picking, setPicking] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [custom, setCustom] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [draftWord, setDraftWord] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [logged, setLogged] = useState<string[] | null>(null);

  const [opening, setOpening] = useState<'chat' | 'edit' | null>(null);
  const [openNotice, setOpenNotice] = useState('');

  // Nothing to show without an entry just saved (say, after a restart).
  useEffect(() => { if (!entry) router.replace('/(tabs)'); }, [entry]);

  // Connection and upload state, kept fresh while the screen is up.
  useFocusEffect(useCallback(() => {
    if (!entry) return;
    let alive = true;
    const check = () => {
      isOnline().then(value => { if (alive) { setOnline(value); setChecked(true); } });
    };
    check();
    const timer = setInterval(check, 5000);
    return () => { alive = false; clearInterval(timer); };
  }, [entry]));

  // Once there's a connection, learn which step to suggest first.
  useEffect(() => {
    // Not before the connection is known, or an offline phone would wait on a request that can't be answered.
    if (!entry || !checked || !online || askedForCheck.current) return;
    askedForCheck.current = true;
    checkDepth(entry.content).then(setDeeper);
  }, [entry, checked, online]);

  if (!entry) return null;

  const opening_text = openingOf(entry.content);
  const allFeelings = [...PRESET_TAGS.emotion, ...custom];
  // The buttons wait a moment for the answer when there's a connection; offline
  // there is nothing to wait for.
  const deciding = !checked || (online && deeper === undefined);
  const suggestDeeper = online && deeper === true;

  function toggle(name: string) {
    setSaveFailed(false);
    if (custom.includes(name)) setCustom(current => current.filter(w => w !== name));
    setChosen(current => (current.includes(name) ? current.filter(w => w !== name) : [...current, name]));
  }

  function addWord() {
    const word = draftWord.trim().replace(/\s+/g, ' ');
    setDraftWord('');
    setAdding(false);
    if (word.length < 2) return; // a single letter isn't a feeling
    const existing = allFeelings.find(w => w.toLowerCase() === word.toLowerCase());
    if (existing) { setChosen(current => (current.includes(existing) ? current : [...current, existing])); return; }
    const formatted = word.charAt(0).toUpperCase() + word.slice(1);
    setCustom(current => [...current, formatted]);
    setChosen(current => [...current, formatted]);
  }

  async function saveFeelings() {
    if (!entry || chosen.length === 0 || saving) return;
    setSaving(true);
    setSaveFailed(false);
    const ok = await addTagsToEntry(entry.id, chosen.map(name => ({ name, category: 'emotion' })));
    setSaving(false);
    if (ok) { setLogged(chosen); setPicking(false); } else setSaveFailed(true);
  }

  // Chat and the editor read the entry from the server, so it has to have
  // reached it first.
  async function openOnceUploaded(kind: 'chat' | 'edit') {
    if (!entry || opening) return;
    if (!online) {
      setOpenNotice(kind === 'edit' ? 'You can edit this once you are back online.' : '');
      return;
    }
    setOpening(kind);
    setOpenNotice('');
    await syncPendingEntries();
    if (await isEntryPending(entry.id)) {
      setOpening(null);
      setOpenNotice('Still saving this entry. Try again in a moment.');
      return;
    }
    setOpening(null);
    router.push(kind === 'chat' ? `/chat/${entry.id}` : `/entry/${entry.id}?edit=1`);
  }

  const goHome = () => router.replace('/(tabs)');

  const doneButton = (
    <Pressable onPress={goHome} accessibilityRole="button">
      {({ pressed }) => (
        <View style={{ alignItems: 'center', justifyContent: 'center', borderRadius: 18, paddingVertical: 17, borderWidth: 1, borderColor: '#D9CFC2', backgroundColor: pressed ? '#EFE7DA' : 'transparent' }}>
          <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 16, color: '#57534e' }}>Done</Text>
        </View>
      )}
    </Pressable>
  );

  const label = (text: string, style?: object) => (
    <Text style={[{ fontFamily: 'Inter_600SemiBold', fontSize: 11, letterSpacing: 1.1, textTransform: 'uppercase', color: '#8a7a6f' }, style]}>{text}</Text>
  );

  const diveDeeper = (
    <ActionButton
      kind={suggestDeeper || logged ? 'primary' : 'secondary'}
      icon="message-circle"
      title="Dive deeper"
      subtitle={online ? 'Talk it through with Wabii' : 'Needs the internet'}
      onPress={() => openOnceUploaded('chat')}
      dimmed={!online}
      busy={opening === 'chat'}
    />
  );
  const logFeelings = logged ? (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 18, paddingHorizontal: 18, paddingVertical: 16, marginBottom: 12, backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#E8E0D7' }}>
      <Feather name="check-circle" size={23} color="#3F7A3F" />
      <View style={{ flex: 1 }}>
        <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 16, color: '#292524' }}>Feelings logged</Text>
        <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12.5, marginTop: 2, color: '#78716c' }}>{logged.join(', ')}</Text>
      </View>
    </View>
  ) : (
    <ActionButton
      kind={suggestDeeper ? 'secondary' : 'primary'}
      icon="smile"
      title="Log how you feel"
      subtitle={online ? 'Pick the emotions behind it' : 'Saved now, synced later'}
      onPress={() => setPicking(true)}
    />
  );

  return (
    <WarmBackground>
      {/* Top controls: back on the left, edit on the right, as on the entry page */}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 24, paddingTop: insets.top + 14, paddingBottom: 12 }}>
        <Pressable onPress={goHome} accessibilityLabel="Back to home" style={{ padding: 4 }}>
          <Feather name="arrow-left" size={22} color="#78716c" />
        </Pressable>
        <Pressable onPress={() => openOnceUploaded('edit')} accessibilityLabel="Edit this entry" style={{ padding: 4 }}>
          {opening === 'edit'
            ? <ActivityIndicator size="small" color="#78716c" />
            : <Feather name="edit-2" size={20} color="#78716c" />}
        </Pressable>
      </View>

      {!picking ? (
        <View style={{ flex: 1 }}>
          {/* Top half: the start of what was written */}
          <View style={{ flex: 1, paddingHorizontal: 24, paddingTop: 20 }}>
            <Text numberOfLines={5} style={{ fontFamily: 'Inter_400Regular', fontSize: 19, lineHeight: 30, color: '#292524' }}>{opening_text}</Text>
          </View>

          {/* Bottom half: the three choices */}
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
            {!!openNotice && (
              <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12.5, color: '#C2410C', marginTop: -4, marginBottom: 10 }}>{openNotice}</Text>
            )}
            {doneButton}
          </View>
        </View>
      ) : (
        <ScrollView
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 8, paddingBottom: insets.bottom + 40 }}>
        {(
          <Animated.View entering={FadeIn.duration(200)}>
            <Text numberOfLines={2} style={{ fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 21, color: '#57534e', marginTop: 14 }}>
              {opening_text}
            </Text>

            <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 20, color: '#1c1917', marginTop: 28 }}>How are you feeling?</Text>
            <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#78716c', marginTop: 4, marginBottom: 16 }}>Pick as many as fit</Text>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {allFeelings.map(name => {
                const on = chosen.includes(name);
                return (
                  <Pressable key={name} onPress={() => toggle(name)} accessibilityRole="button" accessibilityState={{ selected: on }}>
                    <View style={{
                      borderRadius: 18, paddingHorizontal: 14, paddingVertical: 9, borderWidth: 1,
                      backgroundColor: on ? ORANGE : '#ffffff', borderColor: on ? ORANGE : '#E8E0D7',
                    }}>
                      <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 14, color: on ? '#ffffff' : '#44403c' }}>{name}</Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>

            {adding ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14 }}>
                <TextInput
                  autoFocus
                  value={draftWord}
                  onChangeText={setDraftWord}
                  onSubmitEditing={addWord}
                  maxLength={30}
                  returnKeyType="done"
                  placeholder="A word for it"
                  placeholderTextColor="#a8a29e"
                  selectionColor={ORANGE}
                  style={{ flex: 1, fontFamily: 'Inter_400Regular', fontSize: 15, color: '#292524', backgroundColor: '#ffffff', borderRadius: 14, borderWidth: 1, borderColor: '#E8E0D7', paddingHorizontal: 14, paddingVertical: 10 }}
                />
                <Pressable onPress={addWord} hitSlop={8}>
                  <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 15, color: ORANGE }}>Add</Text>
                </Pressable>
              </View>
            ) : (
              <Pressable onPress={() => setAdding(true)} hitSlop={8} style={{ alignSelf: 'flex-start', marginTop: 14 }}>
                <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 14, color: '#8a7a6f' }}>+ add your own</Text>
              </Pressable>
            )}

            {saveFailed && (
              <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#C2410C', marginTop: 16 }}>
                Couldn&apos;t save your feelings. Check your connection and try again.
              </Text>
            )}

            <View style={{ marginTop: 32 }}>
              <Pressable onPress={saveFeelings} accessibilityRole="button">
                {({ pressed }) => (
                  <View style={{
                    alignItems: 'center', justifyContent: 'center', borderRadius: 18, paddingVertical: 16, flexDirection: 'row', gap: 8,
                    backgroundColor: chosen.length === 0 ? '#F4C9B6' : (pressed ? '#D3501F' : ORANGE),
                  }}>
                    {saving && <ActivityIndicator color="#ffffff" />}
                    <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 16, color: '#ffffff' }}>
                      {chosen.length === 0 ? 'Save feelings' : `Save ${chosen.length} ${chosen.length === 1 ? 'feeling' : 'feelings'}`}
                    </Text>
                  </View>
                )}
              </Pressable>
              <Pressable onPress={() => { setPicking(false); setSaveFailed(false); }} hitSlop={12} style={{ alignSelf: 'center', paddingVertical: 14, marginTop: 4 }}>
                <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 15, color: '#78716c' }}>Not now</Text>
              </Pressable>
            </View>
          </Animated.View>
        )}
        </ScrollView>
      )}
    </WarmBackground>
  );
}
