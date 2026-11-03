import { useState, useCallback, useEffect } from 'react';
import { View, Text, SectionList, Pressable, ActivityIndicator, RefreshControl, useWindowDimensions } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { router, useFocusEffect } from 'expo-router';
import { Feather, Ionicons } from '@expo/vector-icons';
import { supabase } from '@/lib/supabase';
import { trackHomeFirstViewed } from '@/lib/analytics';
import { WarmBackground } from '@/components/warm-background';
import { SpinningRing } from '@/components/spinning-ring';
import { COLORS } from '@/constants/colors';
import { calculateStreak } from '@/lib/streak';
import { readStoredSession } from '@/lib/offline-session';
import { isOnline } from '@/lib/connectivity';
import { cacheEntries, currentUserId, getPendingEntries, loadCachedEntries, onEntriesSynced, syncPendingEntries } from '@/lib/offline-entries';

type Entry = {
  id: string;
  content: string;
  created_at: string;
};

type Section = {
  title: string;
  data: Entry[];
};

const CHECK_IN_WORDS = ['Check in', 'Rant', 'Vent', 'Yap', 'Reflect'];

function getTimeOfDayPhrase() {
  const hour = new Date().getHours();
  if (hour < 12) return 'this morning';
  if (hour < 17) return 'this afternoon';
  if (hour < 21) return 'this evening';
  return 'tonight';
}

function getDayLabel(iso: string) {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

function groupByDate(entries: Entry[]): Section[] {
  const groups: Record<string, Entry[]> = {};
  for (const entry of entries) {
    const label = getDayLabel(entry.created_at);
    if (!groups[label]) groups[label] = [];
    groups[label].push(entry);
  }

  return Object.entries(groups).map(([title, data]) => ({ title, data }));
}

function preview(content: string) {
  return content.length > 180 ? content.slice(0, 180).trimEnd() + '…' : content;
}

function getFirstName(nameOrEmail: string) {
  if (nameOrEmail.includes('@')) return '';
  return nameOrEmail.split(/\s+/)[0];
}

// Previous "vivid jewel-tone" palette — kept here so we can revert by
// swapping which array CARD_COLORS points to below.
const CARD_COLORS_VIVID = [
  '#F6C453',
  '#C3DE6B',
  '#4FC1AE',
  '#5B9BD9',
  '#A47FDE',
  '#F0A93A',
  '#35A891',
  '#E0982F',
];

// Same hues as CARD_COLORS_VIVID, blended ~45% toward white for a softer,
// lighter feel while keeping each card's paired text color unchanged.
const CARD_COLORS_LIGHT = [
  '#FADFA0',
  '#DEEDAE',
  '#9EDDD2',
  '#A5C8EA',
  '#CDB9ED',
  '#F7D093',
  '#90CFC3',
  '#EEC68D',
];

const CARD_COLORS = CARD_COLORS_LIGHT;

// A darker shade of each card color above, same order, for the entry text —
// keeps each card tonally consistent instead of using flat black/gray text.
const CARD_TEXT_COLORS = [
  '#6B4400',
  '#3F4D12',
  '#0B3D35',
  '#1B3A5C',
  '#3D2463',
  '#6B3D06',
  '#0E3D33',
  '#5C3A08',
];

export default function HomeScreen() {
  useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => { if (user) trackHomeFirstViewed(user.id); });
  }, []);
  const [sections, setSections] = useState<Section[]>([]);
  const [hasEntries, setHasEntries] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [chatEntryIds, setChatEntryIds] = useState<Set<string>>(new Set());
  const [unsyncedIds, setUnsyncedIds] = useState<Set<string>>(new Set());
  const [firstName, setFirstName] = useState('');
  const [streak, setStreak] = useState(0);
  const timeOfDay = getTimeOfDayPhrase();
  const [wordIndex, setWordIndex] = useState(0);
  const { height: windowHeight } = useWindowDimensions();

  useEffect(() => {
    const id = setInterval(() => setWordIndex(i => (i + 1) % CHECK_IN_WORDS.length), 2600);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    // Read from the saved session, so the name shows even with no connection.
    readStoredSession().then(stored => {
      const user = stored?.user;
      if (!user) return;
      const name = user.user_metadata?.full_name ?? user.user_metadata?.name ?? '';
      if (name) setFirstName(getFirstName(name));
    });
  }, []);

  // Merge what is saved on the phone with entries still waiting to upload.
  async function showEntries(entries: Entry[], chatIds?: Set<string>) {
    const userId = await currentUserId();
    const known = new Set(entries.map(e => e.id));
    const waiting = (await getPendingEntries()).filter(p => p.user_id === userId && !known.has(p.id));
    const merged = [
      ...waiting.map(p => ({ id: p.id, content: p.content, created_at: p.created_at })),
      ...entries,
    ].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

    setUnsyncedIds(new Set(waiting.map(p => p.id)));
    setHasEntries(merged.length > 0);
    setSections(groupByDate(merged));
    setStreak(calculateStreak(merged.map(e => e.created_at)));
    if (chatIds) setChatEntryIds(chatIds);
  }

  async function fetchAll() {
    // Entries saved offline are still waiting on the phone: try to send them.
    syncPendingEntries();

    // Show what is on the phone straight away; never make it wait on the
    // network. (With nothing saved yet, keep the spinner until the server
    // answers instead of flashing the empty state.)
    const cached = await loadCachedEntries();
    await showEntries(cached);
    const online = await isOnline();
    if (cached.length > 0 || !online) setLoading(false);

    // No connection: that is everything there is to show.
    if (!online) return;

    const [entryRes, { data: conversationData }] = await Promise.all([
      supabase.from('journal_entries').select('id, content, created_at').order('created_at', { ascending: false }),
      supabase.from('chat_conversations').select('entry_id'),
    ]);
    // The server couldn't be reached after all: keep the phone's copy.
    if (entryRes.error) return;

    const entries = entryRes.data ?? [];
    cacheEntries(entries);
    await showEntries(entries, new Set((conversationData ?? []).map(c => c.entry_id)));
  }

  // When a background upload finishes, refresh so "on this phone" tags clear.
  useEffect(() => onEntriesSynced(() => { fetchAll(); }), []);

  useFocusEffect(
    useCallback(() => {
      setLoading(true);
      fetchAll().finally(() => setLoading(false));
    }, [])
  );

  if (loading) {
    return (
      <WarmBackground style={{ alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color="#E85D2C" />
      </WarmBackground>
    );
  }

  const blobSize = 260;
  const heroHeight = Math.round(windowHeight * 0.78);

  const hero = (
    <View style={{ minHeight: heroHeight, alignItems: 'center', justifyContent: 'center', paddingBottom: 24 }}>
      <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 21, color: '#3f3a36', marginBottom: 12 }}>
        Hey{firstName ? ` ${firstName}` : ' there'}
      </Text>
      <Text style={{
        fontFamily: 'Inter_700Bold', fontSize: 24, lineHeight: 30, color: '#1c1917',
        textAlign: 'center', paddingHorizontal: 20,
      }}>
        How are you feeling {timeOfDay}?
      </Text>

      <Pressable
        onPress={() => router.push('/(tabs)/new-entry')}
        accessibilityRole="button"
        accessibilityLabel={`${CHECK_IN_WORDS[wordIndex]}. Start a new entry.`}
        style={{ width: blobSize, height: blobSize, alignItems: 'center', justifyContent: 'center', marginTop: 64 }}>
        <View style={{ position: 'absolute' }}>
          <SpinningRing size={blobSize} />
        </View>
        {/* The plus and the cycling word are centred together as one group. */}
        <View style={{ alignItems: 'center', gap: 6 }}>
          <Feather name="plus" size={54} color={COLORS.primary} />
          <View style={{ height: 22, minWidth: 120, alignItems: 'center', justifyContent: 'center' }}>
            <Animated.Text
              key={CHECK_IN_WORDS[wordIndex]}
              entering={FadeIn.duration(400)}
              exiting={FadeOut.duration(250)}
              style={{ position: 'absolute', fontFamily: 'Inter_600SemiBold', fontSize: 17, color: '#1c1917' }}>
              {CHECK_IN_WORDS[wordIndex]}
            </Animated.Text>
          </View>
        </View>
      </Pressable>

      {hasEntries ? (
        <Pressable
          onPress={() => router.push('/streak')}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="View streak details"
          style={{
          flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 28,
          borderWidth: 1.5, borderColor: streak > 0 ? 'rgba(87, 83, 78, 0.3)' : 'rgba(168, 162, 158, 0.35)',
          borderRadius: 20, paddingHorizontal: 15, paddingVertical: 8,
        }}>
          <Ionicons name="flame" size={17} color={streak > 0 ? COLORS.primary : '#a8a29e'} />
          <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 13.5, color: streak > 0 ? '#57534e' : '#a8a29e' }}>
            {streak} day streak
          </Text>
        </Pressable>
      ) : (
        <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 15, color: '#a8a29e', marginTop: 28, textAlign: 'center' }}>
          Whatever's on your mind — get it out.
        </Text>
      )}
    </View>
  );

  return (
    <WarmBackground>
        <SectionList
          sections={sections}
          keyExtractor={item => item.id}
          ListHeaderComponent={hero}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await fetchAll();
                setRefreshing(false);
              }}
              tintColor="#E85D2C"
            />
          }
          contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 40, paddingBottom: 180 }}
          stickySectionHeadersEnabled={false}
          renderSectionHeader={({ section }) => (
            <View style={{ paddingTop: 20, paddingBottom: 6, paddingHorizontal: 4 }}>
              <Text style={{ fontSize: 10, fontFamily: 'Inter_600SemiBold', letterSpacing: 1.4, textTransform: 'uppercase', color: '#c4b9b0' }}>
                {section.title}
              </Text>
            </View>
          )}
          renderItem={({ item }) => {
            const colorIndex = item.id.charCodeAt(0) % CARD_COLORS.length;
            const bg = CARD_COLORS[colorIndex];
            const textColor = CARD_TEXT_COLORS[colorIndex];
            const time = new Date(item.created_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
            const hasChat = chatEntryIds.has(item.id);
            return (
              <Pressable
                onPress={() => router.push(`/entry/${item.id}`)}
                style={{
                  backgroundColor: bg,
                  borderRadius: 16,
                  marginBottom: 10,
                  paddingHorizontal: 18,
                  paddingTop: 14,
                  paddingBottom: 16,
                }}>
                <Text style={{
                  fontSize: 16,
                  fontFamily: 'Inter_400Regular',
                  color: textColor,
                  lineHeight: 25,
                  marginBottom: 10,
                }}>
                  {preview(item.content)}
                </Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={{ fontSize: 11, fontFamily: 'Inter_400Regular', color: textColor, opacity: 0.7 }}>
                      {time}
                    </Text>
                    {unsyncedIds.has(item.id) && (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, opacity: 0.7 }}>
                        <Feather name="cloud-off" size={11} color={textColor} />
                        <Text style={{ fontSize: 10.5, fontFamily: 'Inter_500Medium', color: textColor }}>On this phone</Text>
                      </View>
                    )}
                  </View>
                  {hasChat && (
                    <Pressable
                      onPress={() => router.push(`/chat/${item.id}`)}
                      hitSlop={8}
                      style={{
                        flexDirection: 'row', alignItems: 'center', gap: 4,
                        backgroundColor: 'rgba(255, 255, 255, 0.55)',
                        borderRadius: 12, paddingHorizontal: 8, paddingVertical: 4,
                      }}>
                      <Feather name="message-circle" size={11} color={textColor} />
                      <Text style={{ fontSize: 10, fontFamily: 'Inter_500Medium', color: textColor }}>
                        Continue chat
                      </Text>
                    </Pressable>
                  )}
                </View>
              </Pressable>
            );
          }}
        />
    </WarmBackground>
  );
}
