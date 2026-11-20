import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, ScrollView, KeyboardAvoidingView, Platform, Alert, Keyboard } from 'react-native';
import { useLocalSearchParams, router, useFocusEffect } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { supabase } from '@/lib/supabase';
import { SelectedTag } from '@/components/tag-picker';
import { EntryComposer, Dictation } from '@/components/entry-composer';
import { DraftBanner } from '@/components/draft-banner';
import { WarmBackground } from '@/components/warm-background';
import { useLiveTranscription } from '@/hooks/use-live-transcription';
import { posthog } from '@/lib/posthog';
import { trackEntryTagged } from '@/lib/analytics';
import { clearEditDraft, getPendingEntries, loadCachedEntries, loadEditDraft, saveEditDraft } from '@/lib/offline-entries';

type Entry = {
  id: string;
  content: string;
  created_at: string;
  updated_at: string;
};

type Tag = {
  id: string;
  name: string;
  category: string;
};

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  });
}

export default function EntryDetailScreen() {
  const { id, edit } = useLocalSearchParams<{ id: string; edit?: string }>();
  const [entry, setEntry] = useState<Entry | null>(null);
  const [tags, setTags] = useState<Tag[]>([]);
  const [editTags, setEditTags] = useState<SelectedTag[]>([]);
  const [editing, setEditing] = useState(false);

  // Coming back from the emotion wheel, show the feelings as they are now.
  const firstFocus = useRef(true);
  useFocusEffect(useCallback(() => {
    if (firstFocus.current) { firstFocus.current = false; return; }
    (async () => {
      const waiting = (await getPendingEntries()).find(p => p.id === id);
      if (waiting) {
        setTags(waiting.tags.map(t => ({ id: t.name, name: t.name, category: t.category })));
        return;
      }
      const { data } = await supabase.from('entry_tags').select('tags(id, name, category)').eq('entry_id', id);
      if (data) {
        const loaded = data.map((r: any) => r.tags).filter(Boolean);
        setTags(loaded);
        setEditTags(loaded.map((t: Tag) => ({ name: t.name, category: t.category })) as SelectedTag[]);
      }
    })();
  }, [id]));
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // Set when this is the phone's own copy (not yet uploaded, or offline): read-only.
  const [localNotice, setLocalNotice] = useState('');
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

  // Leaving the screen mid-dictation shouldn't leave the mic open.
  const liveRef = useRef(live);
  useEffect(() => { liveRef.current = live; });
  useFocusEffect(
    useCallback(() => () => { if (liveRef.current.isRecording) liveRef.current.stop(); }, [])
  );

  // Unsaved changes are kept on the phone as you type, the same way a new
  // entry's draft is, so closing the app or leaving this screen never loses
  // them. Saving or discarding removes the draft.
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [clearedDraft, setClearedDraft] = useState<{ content: string; savedAt: string } | null>(null);
  // Only start writing drafts once any existing one has been read back, or the
  // untouched text would overwrite it before it could be restored.
  const [draftReady, setDraftReady] = useState(false);
  // The draft as it was loaded, so reopening doesn't count as an edit and keep
  // pushing back the day it expires.
  const loadedDraftRef = useRef('');

  // Opens the editor, restoring this entry's unsaved changes if there are any.
  async function beginEditing(original: string) {
    setDraftReady(false);
    setClearedDraft(null);
    setEditing(true);
    const draft = await loadEditDraft(id, original);
    if (draft) {
      loadedDraftRef.current = draft.content;
      setContent(draft.content);
      setDraftSavedAt(draft.savedAt);
    } else {
      loadedDraftRef.current = original;
      setContent(original);
      setDraftSavedAt(null);
    }
    setDraftReady(true);
  }

  useEffect(() => {
    if (!editing || !draftReady || !entry) return;
    const t = setTimeout(() => {
      if (content !== loadedDraftRef.current) saveEditDraft(id, content, entry.content);
    }, 600);
    return () => clearTimeout(t);
  }, [content, editing, draftReady, entry, id]);

  // The ✕ and the banner's button both drop the changes, back to the saved text.
  function discardEdits() {
    if (!entry) return;
    setEditing(false);
    setDraftSavedAt(null);
    setClearedDraft(null);
    setContent(entry.content);
    setEditTags(tags.map(t => ({ name: t.name, category: t.category })) as SelectedTag[]);
    clearEditDraft(id);
  }

  function startFresh() {
    if (!entry) return;
    setClearedDraft({ content, savedAt: draftSavedAt ?? new Date().toISOString() });
    loadedDraftRef.current = entry.content;
    setContent(entry.content);
    setDraftSavedAt(null);
    clearEditDraft(id);
  }

  function undoStartFresh() {
    if (!clearedDraft) return;
    loadedDraftRef.current = '';
    setContent(clearedDraft.content);
    setDraftSavedAt(clearedDraft.savedAt);
    setClearedDraft(null);
  }

  // Back while editing keeps the changes as a draft (written right now, not on
  // the usual short delay) instead of throwing them away.
  async function handleBack() {
    if (editing && entry) {
      if (live.isRecording) {
        await live.stop();
        await new Promise(r => setTimeout(r, 60));
      }
      await saveEditDraft(id, contentRef.current, entry.content);
    }
    router.back();
  }

  // The latest text, readable after awaits (dictation lands a moment after stop).
  const contentRef = useRef(content);
  useEffect(() => { contentRef.current = content; });

  useEffect(() => {
    async function fetchEntry() {
      // An entry saved offline lives only on this phone until it uploads.
      const waiting = (await getPendingEntries()).find(p => p.id === id);
      if (waiting) {
        setEntry({ id: waiting.id, content: waiting.content, created_at: waiting.created_at, updated_at: waiting.created_at });
        setContent(waiting.content);
        setTags(waiting.tags.map(t => ({ id: t.name, name: t.name, category: t.category })));
        setLocalNotice("Saved on this phone. It will upload when you're back online.");
        setLoading(false);
        return;
      }

      const [entryRes, tagRes] = await Promise.all([
        supabase.from('journal_entries').select('*').eq('id', id).single(),
        supabase.from('entry_tags').select('tags(id, name, category)').eq('entry_id', id),
      ]);
      const { data: entryData } = entryRes;
      const { data: tagData } = tagRes;
      if (entryData) {
        setEntry(entryData);
        setContent(entryData.content);
        // Coming from the screen after saving, the pencil there opens straight into editing.
        if (edit === '1') beginEditing(entryData.content);
      }
      else if (entryRes.error && entryRes.error.code !== 'PGRST116') {
        // Couldn't reach the server: show the copy kept on the phone, read-only.
        const cached = (await loadCachedEntries()).find(c => c.id === id);
        if (cached) {
          setEntry({ id: cached.id, content: cached.content, created_at: cached.created_at, updated_at: cached.created_at });
          setContent(cached.content);
          setLocalNotice("You're offline. This is the copy saved on your phone.");
        }
      }
      if (tagData) {
        const loaded = tagData.map((r: any) => r.tags).filter(Boolean);
        setTags(loaded);
        setEditTags(loaded.map((t: Tag) => ({ name: t.name, category: t.category })));
      }
      setLoading(false);
    }
    fetchEntry();
  }, [id]);

  async function handleSave() {
    if (!content.trim()) return;
    setSaving(true);

    const { error: err } = await supabase
      .from('journal_entries')
      .update({ content: content.trim() })
      .eq('id', id);
    if (err) { setError(err.message); setSaving(false); return; }

    // Sync tags: delete all existing, re-insert selected
    const { data: { user } } = await supabase.auth.getUser();
    await supabase.from('entry_tags').delete().eq('entry_id', id);
    for (const tag of editTags) {
      const { data: tagRow } = await supabase
        .from('tags')
        .upsert({ user_id: user!.id, name: tag.name, category: tag.category }, { onConflict: 'user_id,name' })
        .select('id')
        .single();
      if (tagRow) await supabase.from('entry_tags').insert({ entry_id: id, tag_id: tagRow.id });
    }

    posthog?.capture('journal_entry_updated', {
      word_count: content.trim().split(/\s+/).length,
      tag_count: editTags.length,
    });
    trackEntryTagged({
      surface: 'entry_edit',
      added: editTags.filter(t => !tags.some(old => old.name === t.name && old.category === t.category)),
      totalTags: editTags.length,
    });

    clearEditDraft(id);
    setDraftSavedAt(null);
    setClearedDraft(null);
    setEntry(prev => prev ? { ...prev, content: content.trim() } : prev);
    setTags(editTags.map(t => ({ id: t.name, name: t.name, category: t.category })));
    setSaving(false);
    setEditing(false);
  }

  function handleDelete() {
    Alert.alert('Delete entry', "This can't be undone.", [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive',
        onPress: async () => {
          const { error: deleteError } = await supabase.from('journal_entries').delete().eq('id', id);
          if (deleteError) {
            setError(deleteError.message);
            return;
          }
          clearEditDraft(id);
          posthog?.capture('journal_entry_deleted');
          router.replace('/(tabs)');
        },
      },
    ]);
  }

  if (loading) {
    return (
      <WarmBackground style={{ alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color="#E85D2C" />
      </WarmBackground>
    );
  }

  if (!entry) {
    return (
      <WarmBackground style={{ alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ fontFamily: 'Inter_400Regular', color: '#a8a29e' }}>Entry not found.</Text>
      </WarmBackground>
    );
  }

  return (
    <WarmBackground>
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      {/* Header */}
      <View style={{
        flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
        paddingHorizontal: 24, paddingTop: 64, paddingBottom: 16,
      }}>
        <Pressable onPress={handleBack} style={{ padding: 4 }}>
          <Feather name="arrow-left" size={22} color="#78716c" />
        </Pressable>
        <View style={{ flexDirection: 'row', gap: 16 }}>
          {editing ? (
            <>
              {/* Both wait while dictating, so a half-finished phrase isn't saved or thrown away. */}
              <Pressable onPress={discardEdits} style={{ padding: 4, opacity: live.isRecording ? 0.35 : 1 }} disabled={live.isRecording}>
                <Feather name="x" size={22} color="#a8a29e" />
              </Pressable>
              <Pressable onPress={handleSave} style={{ padding: 4, opacity: live.isRecording ? 0.35 : 1 }} disabled={saving || live.isRecording}>
                {saving
                  ? <ActivityIndicator size="small" color="#E85D2C" />
                  : <Feather name="check" size={22} color="#E85D2C" />}
              </Pressable>
            </>
          ) : localNotice ? null : (
            <>
              <Pressable onPress={() => router.push(`/chat/${id}`)} style={{ padding: 4 }}>
                <Feather name="message-circle" size={20} color="#78716c" />
              </Pressable>
              <Pressable onPress={() => beginEditing(entry.content)} style={{ padding: 4 }}>
                <Feather name="edit-2" size={20} color="#78716c" />
              </Pressable>
              <Pressable onPress={handleDelete} style={{ padding: 4 }}>
                <Feather name="trash-2" size={20} color="#ef4444" />
              </Pressable>
            </>
          )}
        </View>
      </View>

      {editing ? (
        <View style={{ flex: 1 }}>
          <View style={{ paddingHorizontal: 24, paddingBottom: 4 }}>
            <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 13, color: '#b07d4a' }}>
              {formatDate(entry.created_at)}
            </Text>
          </View>

          <DraftBanner
            savedAt={draftSavedAt}
            cleared={Boolean(clearedDraft)}
            actionLabel="Discard edits"
            clearedText="Edits discarded"
            onStartFresh={startFresh}
            onUndo={undoStartFresh}
          />

          {error ? (
            <View style={{ marginHorizontal: 24, marginTop: 8, backgroundColor: '#fff1f0', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10 }}>
              <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#ef4444' }}>{error}</Text>
            </View>
          ) : null}

          <EntryComposer
            content={content} setContent={setContent}
            tags={editTags} setTags={setEditTags}
            autoFocus
            dictation={{
              isRecording: live.isRecording, connecting: live.connecting, interimText: live.interimText, error: live.error, errorKind: live.errorKind, offline: live.offline,
              dismissError: live.dismissError, noticeAction: live.noticeAction,
              amplitude: live.amplitude, start: startDictation, stop: stopDictation, cancel: cancelDictation,
            } satisfies Dictation}
          />
        </View>
      ) : (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }}>
          {/* Date */}
          <View style={{ paddingHorizontal: 24, paddingBottom: 16 }}>
            <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 13, color: '#b07d4a' }}>
              {formatDate(entry.created_at)}
            </Text>
          </View>

          {localNotice ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 24, marginBottom: 14, backgroundColor: '#f0ebe3', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10 }}>
              <Feather name="cloud-off" size={14} color="#78716c" />
              <Text style={{ flex: 1, fontFamily: 'Inter_400Regular', fontSize: 12.5, color: '#78716c', lineHeight: 17 }}>{localNotice}</Text>
            </View>
          ) : null}

          {error ? (
            <View style={{ marginHorizontal: 24, marginBottom: 12, backgroundColor: '#fff1f0', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10 }}>
              <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#ef4444' }}>{error}</Text>
            </View>
          ) : null}

          <Text style={{
            paddingHorizontal: 24, paddingBottom: 24,
            fontSize: 18, fontFamily: 'Inter_400Regular',
            color: '#292524', lineHeight: 30,
          }}>
            {entry.content}
          </Text>

          {/* Tags */}
          {tags.length > 0 && (
            <View style={{ paddingHorizontal: 24, paddingBottom: 16, flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {tags.map(tag => (
                <View
                  key={tag.id}
                  style={{ backgroundColor: '#f0ebe3', borderRadius: 20, paddingHorizontal: 12, paddingVertical: 5 }}>
                  <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 12, color: '#78716c' }}>{tag.name}</Text>
                </View>
              ))}
            </View>
          )}

          {/* Name or change the feelings on the emotion wheel. Only when the entry can be changed:
              on the server (online) or still waiting on this phone. */}
          {(!localNotice || localNotice.startsWith('Saved on this phone')) && tags.filter(t => t.category === 'emotion').length < 3 && (
            <Pressable
              onPress={() => router.push(`/emotion-wheel?entryId=${id}`)}
              accessibilityRole="button"
              style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 7, marginHorizontal: 24, marginBottom: 40, paddingVertical: 8 }}>
              <Feather name="smile" size={16} color="#E85D2C" />
              <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 13.5, color: '#E85D2C' }}>
                {tags.some(t => t.category === 'emotion') ? 'Add another feeling' : 'Name your emotions'}
              </Text>
            </Pressable>
          )}
        </ScrollView>
      )}
    </KeyboardAvoidingView>
    </WarmBackground>
  );
}
