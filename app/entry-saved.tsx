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
const GIST_TIMEOUT_MS = 9000;

function formatWhen(iso: string) {
  const d = new Date(iso);
  const day = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
  return `${day}, ${time}`;
}

// The first lines of what was written, cut at a word.
function excerptOf(text: string, limit = 140) {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= limit) return t;
  const cut = t.slice(0, limit);
  const space = cut.lastIndexOf(' ');
  return `${cut.slice(0, space > limit * 0.6 ? space : limit)}…`;
}

// A short summary from the server. Null for anything that goes wrong, so the
// screen can fall back to the person's own words.
async function fetchGist(content: string): Promise<string | null> {
  try {
    const request = supabase.functions.invoke('entry-gist', { body: { content } })
      .then(({ data, error }) => (error || typeof data?.gist !== 'string' || !data.gist.trim() ? null : data.gist.trim()));
    const timeout = new Promise<null>(resolve => setTimeout(() => resolve(null), GIST_TIMEOUT_MS));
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

export default function EntrySavedScreen() {
  const insets = useSafeAreaInsets();
  const entry = useRef(getLastSavedEntry()).current;

  const [online, setOnline] = useState(true);
  const [checked, setChecked] = useState(false); // whether the connection has been tested yet
  const [stillOnPhone, setStillOnPhone] = useState(true);
  const [gist, setGist] = useState<string | null | undefined>(undefined); // undefined: not asked yet
  const [gistPending, setGistPending] = useState(false);
  const askedForGist = useRef(false);

  const [picking, setPicking] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [custom, setCustom] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [draftWord, setDraftWord] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [logged, setLogged] = useState<string[] | null>(null);

  const [opening, setOpening] = useState(false);
  const [openNotice, setOpenNotice] = useState('');

  // Nothing to show without an entry just saved (say, after a restart).
  useEffect(() => { if (!entry) router.replace('/(tabs)'); }, [entry]);

  // Connection and upload state, kept fresh while the screen is up.
  useFocusEffect(useCallback(() => {
    if (!entry) return;
    let alive = true;
    const check = () => {
      isOnline().then(value => { if (alive) { setOnline(value); setChecked(true); } });
      isEntryPending(entry.id).then(value => { if (alive) setStillOnPhone(value); });
    };
    check();
    const timer = setInterval(check, 5000);
    return () => { alive = false; clearInterval(timer); };
  }, [entry]));

  // Ask for the gist once there's a connection; the person's own words show meanwhile.
  useEffect(() => {
    // Not before the connection is known, or an offline phone would wait on a request that can't be answered.
    if (!entry || !checked || !online || askedForGist.current) return;
    askedForGist.current = true;
    setGistPending(true);
    fetchGist(entry.content).then(result => { setGist(result); setGistPending(false); });
  }, [entry, checked, online]);

  if (!entry) return null;

  const excerpt = excerptOf(entry.content);
  const hasGist = typeof gist === 'string';
  const savedOnPhoneOnly = !online && stillOnPhone;
  const allFeelings = [...PRESET_TAGS.emotion, ...custom];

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

  // Chat reads the entry from the server, so it has to have reached it first.
  async function diveDeeper() {
    if (!entry || opening || !online) return;
    setOpening(true);
    setOpenNotice('');
    await syncPendingEntries();
    if (await isEntryPending(entry.id)) {
      setOpening(false);
      setOpenNotice('Still saving this entry. Try again in a moment.');
      return;
    }
    setOpening(false);
    router.push(`/chat/${entry.id}`);
  }

  const header = (
    <View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Feather name={savedOnPhoneOnly ? 'smartphone' : 'check-circle'} size={19} color={savedOnPhoneOnly ? '#6b5d52' : '#3F7A3F'} />
        <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 14, color: savedOnPhoneOnly ? '#6b5d52' : '#3F7A3F' }}>
          {savedOnPhoneOnly ? 'Saved on this phone' : 'Entry saved'}
        </Text>
      </View>
      <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12.5, color: '#8a7a6f', marginTop: 4 }}>{formatWhen(entry.createdAt)}</Text>
    </View>
  );

  const label = (text: string, style?: object) => (
    <Text style={[{ fontFamily: 'Inter_600SemiBold', fontSize: 11, letterSpacing: 1.1, textTransform: 'uppercase', color: '#8a7a6f' }, style]}>{text}</Text>
  );

  return (
    <WarmBackground>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 24, paddingTop: insets.top + 28, paddingBottom: insets.bottom + 40 }}>
        {header}

        {!picking && (
          <Animated.View entering={FadeIn.duration(200)}>
            {/* The gist, or the person's own first lines while it loads or isn't available */}
            {hasGist ? (
              <>
                {label('The gist', { marginTop: 28, marginBottom: 10 })}
                <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 21, lineHeight: 31, color: '#1c1917' }}>{gist}</Text>
                <View style={{ borderLeftWidth: 2, borderLeftColor: '#D9C8B6', paddingLeft: 12, marginTop: 14 }}>
                  <Text numberOfLines={3} style={{ fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 22, color: '#78716c' }}>{excerpt}</Text>
                </View>
              </>
            ) : gistPending || !checked ? (
              <>
                {label('The gist', { marginTop: 28, marginBottom: 12 })}
                <View style={{ height: 16, borderRadius: 8, backgroundColor: '#E6DDD0', width: '92%', marginBottom: 9 }} />
                <View style={{ height: 16, borderRadius: 8, backgroundColor: '#E6DDD0', width: '66%' }} />
                <View style={{ borderLeftWidth: 2, borderLeftColor: '#D9C8B6', paddingLeft: 12, marginTop: 18 }}>
                  <Text numberOfLines={3} style={{ fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 22, color: '#78716c' }}>{excerpt}</Text>
                </View>
              </>
            ) : (
              <>
                {label('What you wrote', { marginTop: 28, marginBottom: 10 })}
                <Text numberOfLines={6} style={{ fontFamily: 'Inter_400Regular', fontSize: 16, lineHeight: 25, color: '#44403c' }}>{excerptOf(entry.content, 260)}</Text>
              </>
            )}

            {label('What next?', { marginTop: 36, marginBottom: 12 })}
            <ActionButton
              kind="primary"
              icon="message-circle"
              title="Dive deeper"
              subtitle={online ? 'Talk it through with Wabii' : 'Needs the internet'}
              onPress={diveDeeper}
              dimmed={!online}
              busy={opening}
            />
            {!!openNotice && (
              <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12.5, color: '#C2410C', marginTop: -4, marginBottom: 10 }}>{openNotice}</Text>
            )}

            {logged ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 18, paddingHorizontal: 18, paddingVertical: 16, marginBottom: 12, backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#E8E0D7' }}>
                <Feather name="check-circle" size={23} color="#3F7A3F" />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 16, color: '#292524' }}>Feelings logged</Text>
                  <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12.5, marginTop: 2, color: '#78716c' }}>{logged.join(', ')}</Text>
                </View>
              </View>
            ) : (
              <ActionButton
                kind="secondary"
                icon="smile"
                title="Log how you feel"
                subtitle={online ? 'Pick the emotions behind it' : 'Saved now, synced later'}
                onPress={() => setPicking(true)}
              />
            )}

            <Pressable onPress={() => router.replace('/(tabs)')} hitSlop={12} style={{ alignSelf: 'center', paddingVertical: 14, marginTop: 6 }}>
              <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 15, color: '#78716c' }}>Done</Text>
            </Pressable>
          </Animated.View>
        )}

        {picking && (
          <Animated.View entering={FadeIn.duration(200)}>
            <Text numberOfLines={2} style={{ fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 21, color: '#57534e', marginTop: 14 }}>
              {hasGist ? gist : excerptOf(entry.content, 90)}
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
    </WarmBackground>
  );
}
