import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, Alert, ScrollView, KeyboardAvoidingView, Platform, Keyboard, BackHandler, useWindowDimensions } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { supabase } from '@/lib/supabase';
import { posthog } from '@/lib/posthog';
import { trackEntryTagged } from '@/lib/analytics';
import { isOnline } from '@/lib/connectivity';
import {
  clearEditDraft, currentUserId, getEntryEmotionNames, getPendingEntries, isEntryPending,
  loadCachedEntries, loadEditDraft, saveEditDraft, syncPendingEntries,
} from '@/lib/offline-entries';
import { getLastSavedEntry, getLoggedEmotions } from '@/lib/last-saved-entry';
import { EMOTION_CORES, pickForTagName } from '@/lib/emotions';
import { COLORS } from '@/constants/colors';
import { WarmBackground } from '@/components/warm-background';
import { SelectedTag } from '@/components/tag-picker';
import { EntryComposer, Dictation } from '@/components/entry-composer';
import { DraftBanner } from '@/components/draft-banner';
import { useLiveTranscription } from '@/hooks/use-live-transcription';

const ORANGE = '#E85D2C';
const MAX_FEELINGS = 3; // per entry

type Shown = { content: string; createdAt: string };
type EntryTag = { id: string; name: string; category: string };

function whenText(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `${day}, ${time}`;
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

// The entry's tags, or null if they can't be read right now (offline).
async function loadTags(id: string): Promise<EntryTag[] | null> {
  try {
    const waiting = (await getPendingEntries()).find(p => p.id === id);
    if (waiting) return waiting.tags.map(t => ({ id: t.name, name: t.name, category: t.category }));
    if (!(await isOnline())) return null;
    const { data, error } = await supabase.from('entry_tags').select('tags(id, name, category)').eq('entry_id', id);
    if (error || !data) return null;
    // deno-lint-ignore no-explicit-any
    return data.map((row: any) => row.tags).filter(Boolean) as EntryTag[];
  } catch {
    return null;
  }
}

const sameTag = (a: { name: string; category: string }, b: { name: string; category: string }) =>
  a.name === b.name && a.category === b.category;

function ActionButton({ icon, title, subtitle, onPress, dimmed, busy }: {
  icon: keyof typeof Feather.glyphMap;
  title: string;
  subtitle: string;
  onPress: () => void;
  dimmed?: boolean;
  busy?: boolean;
}) {
  // Visuals sit in a plain View via the children function — Pressable's `style`
  // function is dropped on device by NativeWind's interop.
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ disabled: !!dimmed }}>
      {({ pressed }) => (
        <View style={{
          flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 18, paddingHorizontal: 18, paddingVertical: 16, marginBottom: 12,
          backgroundColor: pressed ? '#faf6f0' : '#ffffff',
          borderWidth: 1, borderColor: '#E8E0D7',
          opacity: dimmed ? 0.55 : 1,
        }}>
          {busy
            ? <ActivityIndicator color={ORANGE} />
            : <Feather name={icon} size={23} color={ORANGE} />}
          <View style={{ flex: 1 }}>
            <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 16, color: '#292524' }}>{title}</Text>
            <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12.5, marginTop: 2, color: '#78716c' }}>{subtitle}</Text>
          </View>
        </View>
      )}
    </Pressable>
  );
}

// The one screen for an entry, right after saving and when opening an older
// one. It reads as the whole entry with its feelings and what to do next; tap
// the text and the same page turns into the new-entry composer, so there is no
// separate page for the full text or for editing.
export function EntryOverview({ entryId, fromSave }: { entryId: string; fromSave: boolean }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();

  // Straight after saving, the entry is already in memory, so there is nothing to wait for.
  const seeded = useRef(fromSave ? getLastSavedEntry() : null);
  const [shown, setShown] = useState<Shown | null>(
    seeded.current && seeded.current.id === entryId ? { content: seeded.current.content, createdAt: seeded.current.createdAt } : null,
  );
  const [loaded, setLoaded] = useState(shown !== null); // false until the first look for the entry has finished
  const [tags, setTags] = useState<EntryTag[]>([]);

  const [online, setOnline] = useState(true);
  const [logged, setLogged] = useState<string[] | null>(null);

  const [opening, setOpening] = useState<'chat' | 'edit' | null>(null);
  const [notice, setNotice] = useState('');

  // ---- Editing ----
  const [editing, setEditing] = useState(false);
  const [content, setContent] = useState('');
  const [editTags, setEditTags] = useState<SelectedTag[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Unsaved changes are kept on the phone as you type, the same way a new
  // entry's draft is, so closing the app never loses them.
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [clearedDraft, setClearedDraft] = useState<{ content: string; tags: SelectedTag[] } | null>(null);
  // Only start writing drafts once any existing one has been read back, or the
  // untouched text would overwrite it before it could be restored.
  const [draftReady, setDraftReady] = useState(false);
  // The draft as it was loaded, so reopening doesn't count as an edit and keep
  // pushing back the day it expires.
  const loadedDraftRef = useRef('');

  // Dictation appends speech onto whatever was already written. `base` is the
  // text as it stood when the mic was tapped; each finalized phrase replaces the
  // session transcript, so base + transcript is always the full text.
  const dictationBaseRef = useRef('');
  const live = useLiveTranscription({
    analyticsSurface: 'entry_edit',
    onFinalTranscript: (sessionTranscript) => {
      const base = dictationBaseRef.current;
      const sep = base && sessionTranscript && !/\s$/.test(base) ? ' ' : '';
      setContent(`${base}${sep}${sessionTranscript}`);
    },
  });

  // Latest values for callbacks that run after an await or from the back button.
  const contentRef = useRef(content);
  const liveRef = useRef(live);
  const editingRef = useRef(editing);
  useEffect(() => {
    contentRef.current = content;
    liveRef.current = live;
    editingRef.current = editing;
  });
  // After a failed save on the way out, the next back press just leaves.
  const leaveAnywayRef = useRef(false);

  const nonEmotionTags = tags.filter(t => t.category !== 'emotion');
  const savedText = shown?.content ?? '';
  const tagsDirty = editing && (
    editTags.length !== nonEmotionTags.length || editTags.some(e => !nonEmotionTags.some(t => sameTag(t, e)))
  );
  const dirty = editing && (content !== savedText || tagsDirty);

  // Connection state, kept fresh while the screen is up.
  useFocusEffect(useCallback(() => {
    let alive = true;
    const check = () => {
      isOnline().then(value => { if (alive) setOnline(value); });
    };
    check();
    const timer = setInterval(check, 5000);
    return () => { alive = false; clearInterval(timer); };
  }, []));

  // The entry, its tags and its feelings, looked at again each time the screen
  // comes back (from the emotion wheel, say).
  useFocusEffect(useCallback(() => {
    let alive = true;
    // Feelings picked on the wheel are in memory at once; the stored list replaces them when it can be read.
    setLogged(getLoggedEmotions(entryId));
    loadEntry(entryId).then(found => {
      if (!alive) return;
      if (found) setShown(found);
      setLoaded(true);
    });
    loadTags(entryId).then(found => { if (alive && found) setTags(found); });
    getEntryEmotionNames(entryId).then(names => {
      if (alive && names) setLogged(names);
    });
    return () => { alive = false; };
  }, [entryId]));

  // Leaving the screen mid-dictation shouldn't leave the mic open.
  useFocusEffect(
    useCallback(() => () => { if (liveRef.current.isRecording) liveRef.current.stop(); }, [])
  );

  // Draft written as you type, a moment after you pause.
  useEffect(() => {
    if (!editing || !draftReady || !shown) return;
    const t = setTimeout(() => {
      if (content !== loadedDraftRef.current) saveEditDraft(entryId, content, shown.content);
    }, 600);
    return () => clearTimeout(t);
  }, [content, editing, draftReady, shown, entryId]);

  const goBack = () => {
    if (fromSave) router.replace('/(tabs)');
    else if (router.canGoBack()) router.back();
    else router.replace('/(tabs)');
  };

  // Opens the editor on this page, restoring unsaved changes if there are any.
  async function beginEditing() {
    if (!shown) return;
    const original = shown.content;
    leaveAnywayRef.current = false;
    setDraftReady(false);
    setClearedDraft(null);
    setError('');
    setNotice('');
    setContent(original);
    setEditTags(nonEmotionTags.map(t => ({ name: t.name, category: t.category })) as SelectedTag[]);
    setEditing(true);
    const draft = await loadEditDraft(entryId, original);
    if (draft) {
      loadedDraftRef.current = draft.content;
      setContent(draft.content);
      setDraftSavedAt(draft.savedAt);
    } else {
      loadedDraftRef.current = original;
      setDraftSavedAt(null);
    }
    setDraftReady(true);
  }

  // Throws the changes away, back to the saved entry. Can be undone from the banner.
  function discardChanges() {
    if (!shown) return;
    setClearedDraft({ content, tags: editTags });
    loadedDraftRef.current = shown.content;
    setContent(shown.content);
    setEditTags(nonEmotionTags.map(t => ({ name: t.name, category: t.category })) as SelectedTag[]);
    setDraftSavedAt(null);
    clearEditDraft(entryId);
  }

  function undoDiscard() {
    if (!clearedDraft) return;
    loadedDraftRef.current = '';
    setContent(clearedDraft.content);
    setEditTags(clearedDraft.tags);
    setClearedDraft(null);
  }

  // Writes the text and tag changes to the server. Returns whether it worked.
  async function saveEdits(): Promise<boolean> {
    const text = contentRef.current.trim();
    if (!text) { setError('Add something before saving.'); return false; }
    setError('');
    if (!(await isOnline())) {
      setError("You're offline. Your changes are kept as a draft; save once you're back online.");
      return false;
    }
    setSaving(true);
    try {
      const { error: updateErr } = await supabase.from('journal_entries').update({ content: text }).eq('id', entryId);
      if (updateErr) { setError("Couldn't save. Your changes are kept as a draft."); return false; }

      // Only the tags that changed are touched (feelings are never edited here).
      const removed = nonEmotionTags.filter(t => !editTags.some(e => sameTag(e, t)));
      const added = editTags.filter(e => !nonEmotionTags.some(t => sameTag(t, e)));
      let tagFailed = false;
      if (removed.length > 0) {
        const { error: delErr } = await supabase.from('entry_tags').delete().eq('entry_id', entryId).in('tag_id', removed.map(t => t.id));
        if (delErr) tagFailed = true;
      }
      if (added.length > 0) {
        const userId = await currentUserId();
        if (!userId) tagFailed = true;
        else {
          for (const tag of added) {
            const { data: tagRow, error: tagErr } = await supabase
              .from('tags')
              .upsert({ user_id: userId, name: tag.name, category: tag.category }, { onConflict: 'user_id,name' })
              .select('id')
              .single();
            if (tagErr || !tagRow) { tagFailed = true; continue; }
            const { error: linkErr } = await supabase.from('entry_tags').insert({ entry_id: entryId, tag_id: tagRow.id });
            if (linkErr && linkErr.code !== '23505') tagFailed = true; // already attached is fine
          }
        }
      }

      // Search reads the entry's meaning from this, so refresh it for the new text.
      if (text !== savedText.trim()) {
        supabase.functions.invoke('embed-entry', { body: { entry_id: entryId, content: text } }).catch(() => {});
      }

      posthog?.capture('journal_entry_updated', { word_count: text.split(/\s+/).length, tag_count: editTags.length });
      trackEntryTagged({ surface: 'entry_edit', added, totalTags: editTags.length });

      clearEditDraft(entryId);
      setDraftSavedAt(null);
      setClearedDraft(null);
      setShown(prev => (prev ? { ...prev, content: text } : prev));
      const fresh = await loadTags(entryId);
      if (fresh) setTags(fresh);
      if (tagFailed) setNotice('Your text is saved, but some tag changes did not save.');
      setEditing(false);
      return true;
    } finally {
      setSaving(false);
    }
  }

  // Back while editing saves the changes quietly, the same as on a new entry.
  // If that can't happen right now the changes stay as a draft, and the next
  // back press leaves anyway.
  async function handleBack() {
    if (editingRef.current) {
      if (liveRef.current.isRecording) {
        await liveRef.current.stop();
        await new Promise(r => setTimeout(r, 60));
      }
      const text = contentRef.current;
      const changed = text !== savedText || tagsDirty;
      if (changed && text.trim() && !leaveAnywayRef.current) {
        const ok = await saveEdits();
        if (!ok) {
          await saveEditDraft(entryId, text, savedText);
          leaveAnywayRef.current = true;
          return;
        }
      }
    }
    goBack();
  }
  const backRef = useRef(handleBack);
  useEffect(() => { backRef.current = handleBack; });
  useFocusEffect(useCallback(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!editingRef.current) return false;
      backRef.current();
      return true;
    });
    return () => sub.remove();
  }, []));

  async function startDictation() {
    Keyboard.dismiss();
    dictationBaseRef.current = content;
    await live.start();
  }

  async function stopDictation() {
    await live.stop();
  }

  // Cancel throws away everything dictated this round, restoring the text as
  // it was when the mic was tapped.
  async function cancelDictation() {
    await live.stop();
    setContent(dictationBaseRef.current);
  }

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
      setNotice(kind === 'edit' ? 'Still saving this entry. You can edit it in a moment.' : 'Still saving this entry. Try again in a moment.');
      return;
    }
    setOpening(null);
    if (kind === 'chat') router.push(`/chat/${entryId}`);
    else await beginEditing();
  }

  function askToDelete() {
    Alert.alert('Delete entry', "This can't be undone.", [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive',
        onPress: async () => {
          if (!(await isOnline())) { setNotice('You can delete this once you are back online.'); return; }
          if (await isEntryPending(entryId)) { setNotice('Still saving this entry. Try again in a moment.'); return; }
          const { error: deleteErr } = await supabase.from('journal_entries').delete().eq('id', entryId);
          if (deleteErr) { setNotice("Couldn't delete this entry. Try again."); return; }
          clearEditDraft(entryId);
          posthog?.capture('journal_entry_deleted');
          router.replace('/(tabs)');
        },
      },
    ]);
  }

  const label = (value: string, style?: object) => (
    <Text style={[{ fontFamily: 'Inter_600SemiBold', fontSize: 11, letterSpacing: 1.1, textTransform: 'uppercase', color: '#8a7a6f' }, style]}>{value}</Text>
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

  const hasContent = content.trim().length > 0 && !live.isRecording;
  const canSave = hasContent && dirty && !saving;
  const dictation = {
    isRecording: live.isRecording, connecting: live.connecting, interimText: live.interimText, error: live.error, errorKind: live.errorKind, offline: live.offline,
    dismissError: live.dismissError, noticeAction: live.noticeAction,
    amplitude: live.amplitude, start: startDictation, stop: stopDictation, cancel: cancelDictation,
  } satisfies Dictation;

  // The header is the same on a new entry: back on the left, and Save on the
  // right while writing. Reading shows delete instead.
  const header = (
    <View style={{
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
      paddingHorizontal: 24, paddingTop: 64, paddingBottom: 12,
    }}>
      <Pressable onPress={() => backRef.current()} accessibilityLabel={fromSave && !editing ? 'Back to home' : 'Back'} style={{ padding: 4 }}>
        <Feather name="arrow-left" size={22} color="#78716c" />
      </Pressable>
      {editing ? (
        <Pressable
          onPress={() => saveEdits()}
          disabled={!canSave}
          accessibilityRole="button"
          style={{ backgroundColor: canSave ? COLORS.primary : '#e7e5e4', borderRadius: 20, paddingHorizontal: 20, paddingVertical: 8 }}>
          {saving
            ? <ActivityIndicator color="white" size="small" />
            : <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 14, color: canSave ? '#ffffff' : '#a8a29e' }}>Save</Text>}
        </Pressable>
      ) : (
        <Pressable onPress={askToDelete} accessibilityLabel="Delete this entry" style={{ padding: 4 }}>
          <Feather name="trash-2" size={20} color="#ef4444" />
        </Pressable>
      )}
    </View>
  );

  const dateLine = !!whenText(shown.createdAt) && (
    <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#a8a29e' }}>{whenText(shown.createdAt)}</Text>
  );

  return (
    <WarmBackground>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        {header}

        {editing ? (
          <View style={{ flex: 1 }}>
            <View style={{ paddingHorizontal: 24, paddingBottom: 4 }}>{dateLine}</View>

            {draftSavedAt || (clearedDraft && !dirty) ? (
              <DraftBanner
                savedAt={draftSavedAt}
                cleared={Boolean(clearedDraft) && !dirty}
                actionLabel="Discard edits"
                clearedText="Edits discarded"
                onStartFresh={discardChanges}
                onUndo={undoDiscard}
              />
            ) : dirty ? (
              <View style={{ flexDirection: 'row', gap: 6, paddingHorizontal: 24, marginTop: 4 }}>
                <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12.5, color: '#a8a29e' }}>Edited ·</Text>
                <Pressable onPress={discardChanges} hitSlop={8}>
                  <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 12.5, color: COLORS.primary }}>Discard changes</Text>
                </Pressable>
              </View>
            ) : null}

            {error ? (
              <View style={{ marginHorizontal: 24, marginTop: 8, backgroundColor: '#fff1f0', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10 }}>
                <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#ef4444' }}>{error}</Text>
              </View>
            ) : null}

            <EntryComposer
              content={content} setContent={setContent}
              tags={editTags} setTags={setEditTags}
              autoFocus
              dictation={dictation}
            />
          </View>
        ) : (
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 4, paddingBottom: insets.bottom + 32 }}
            keyboardShouldPersistTaps="handled">
            {dateLine}

            {/* The whole entry. Tapping it opens the editor on this same page. */}
            <Pressable
              onPress={() => openOnceUploaded('edit')}
              accessibilityRole="button"
              accessibilityLabel="Edit this entry"
              accessibilityHint="Opens the text for editing"
              style={{ marginTop: 10, opacity: opening === 'edit' ? 0.6 : 1 }}>
              <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 18, lineHeight: 30, color: '#1c1917' }}>{shown.content.replace(/\s+$/, '')}</Text>
            </Pressable>

            {!!notice && (
              <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12.5, color: '#C2410C', marginTop: 12 }}>{notice}</Text>
            )}

            {nonEmotionTags.length > 0 && (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 16 }}>
                {nonEmotionTags.map(tag => (
                  <View key={`${tag.category}-${tag.name}`} style={{ backgroundColor: '#f0ebe3', borderRadius: 20, paddingHorizontal: 12, paddingVertical: 5 }}>
                    <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 12, color: '#78716c' }}>{tag.name}</Text>
                  </View>
                ))}
              </View>
            )}

            {tiles}

            <View style={{ marginTop: 32 }}>
              {label('What next?', { marginBottom: 12 })}
              <ActionButton
                icon="smile"
                title="Name your emotions"
                subtitle={online ? 'Tap on the emotion that feels closest to you now' : 'Saved now, synced later'}
                onPress={openWheel}
              />
              <ActionButton
                icon="message-circle"
                title="Dive deeper"
                subtitle={online ? 'Talk it through' : 'Needs the internet'}
                onPress={() => openOnceUploaded('chat')}
                dimmed={!online}
                busy={opening === 'chat'}
              />
            </View>
          </ScrollView>
        )}
      </KeyboardAvoidingView>
    </WarmBackground>
  );
}
