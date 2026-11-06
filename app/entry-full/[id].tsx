import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, Pressable, ActivityIndicator, ScrollView, KeyboardAvoidingView, Platform, Alert, Keyboard } from 'react-native';
import { useLocalSearchParams, router, useFocusEffect } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { supabase } from '@/lib/supabase';
import { TagPicker, SelectedTag } from '@/components/tag-picker';
import { WarmBackground } from '@/components/warm-background';
import { useLiveTranscription } from '@/hooks/use-live-transcription';
import { posthog } from '@/lib/posthog';
import { trackEntryTagged } from '@/lib/analytics';
import { getPendingEntries, loadCachedEntries } from '@/lib/offline-entries';

function formatDuration(ms: number) {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

function KeyboardDismissButton() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, () => setVisible(true));
    const hideSub = Keyboard.addListener(hideEvent, () => setVisible(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  if (!visible) return null;
  return (
    <View style={{ alignItems: 'flex-end', paddingHorizontal: 24, paddingBottom: 10 }}>
      <Pressable
        onPress={() => Keyboard.dismiss()}
        hitSlop={10}
        style={{
          width: 40, height: 40, borderRadius: 20, backgroundColor: '#ffffff',
          alignItems: 'center', justifyContent: 'center',
          shadowColor: '#1c1917', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.06, shadowRadius: 6, elevation: 2,
        }}>
        <Feather name="chevron-down" size={20} color="#78716c" />
      </Pressable>
    </View>
  );
}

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
  const dictationBaseRef = useRef('');
  // While dictating, keep the newest words in view as the text grows.
  const dictationScrollRef = useRef<ScrollView>(null);
  const { isRecording: isDictating, connecting: dictationConnecting, interimText, error: dictationError, durationMs, start: startDictationEngine, stop: stopDictationEngine } = useLiveTranscription({
    analyticsSurface: 'entry_edit',
    onFinalTranscript: (sessionTranscript) => {
      const base = dictationBaseRef.current;
      setContent(`${base}${base && sessionTranscript ? ' ' : ''}${sessionTranscript}`.trim());
    },
  });

  async function startDictation() {
    dictationBaseRef.current = content;
    await startDictationEngine();
  }

  async function stopDictation() {
    await stopDictationEngine();
  }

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
        if (edit === '1') setEditing(true);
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
        <Pressable onPress={() => router.back()} style={{ padding: 4 }}>
          <Feather name="arrow-left" size={22} color="#78716c" />
        </Pressable>
        <View style={{ flexDirection: 'row', gap: 16 }}>
          {editing ? (
            <>
              <Pressable
                onPress={isDictating ? stopDictation : startDictation}
                disabled={dictationConnecting}
                style={{ padding: 4 }}>
                {dictationConnecting
                  ? <ActivityIndicator size="small" color="#a8a29e" />
                  : <Feather name={isDictating ? 'square' : 'mic'} size={20} color={isDictating ? '#ef4444' : '#78716c'} />}
              </Pressable>
              <Pressable onPress={() => { setEditing(false); setContent(entry.content); setEditTags(tags.map(t => ({ name: t.name, category: t.category }))); }} style={{ padding: 4 }} disabled={isDictating}>
                <Feather name="x" size={22} color="#a8a29e" />
              </Pressable>
              <Pressable onPress={handleSave} style={{ padding: 4 }} disabled={saving || isDictating}>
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
              <Pressable onPress={() => setEditing(true)} style={{ padding: 4 }}>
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
          <View style={{ paddingHorizontal: 24, paddingBottom: 16 }}>
            <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 13, color: '#b07d4a' }}>
              {formatDate(entry.created_at)}
            </Text>
          </View>

          {(error || dictationError) ? (
            <View style={{ marginHorizontal: 24, marginBottom: 12, backgroundColor: '#fff1f0', borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10 }}>
              <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#ef4444' }}>{error || dictationError}</Text>
            </View>
          ) : null}

          {isDictating && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 24, marginBottom: 12 }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: '#ef4444' }} />
              <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 13, color: '#78716c' }}>
                Listening… {formatDuration(durationMs)}
              </Text>
            </View>
          )}

          {/* A bounded, flex:1 multiline input handles its own internal
              scrolling natively — an unbounded auto-growing one inside a
              ScrollView can't be dragged to scroll once it fills the screen.
              While dictating, content updates live from speech, so it's shown
              as read-only text instead of an editable field — editing it
              mid-dictation would fight with the incoming transcript. */}
          {isDictating ? (
            <ScrollView
              ref={dictationScrollRef}
              style={{ flex: 1 }}
              contentContainerStyle={{ paddingHorizontal: 24, paddingVertical: 8 }}
              onContentSizeChange={() => dictationScrollRef.current?.scrollToEnd({ animated: false })}>
              <Text style={{ fontSize: 18, fontFamily: 'Inter_400Regular', color: '#1c1917', lineHeight: 30 }}>
                {content}
                {interimText ? <Text style={{ color: '#a8a29e' }}>{content ? ' ' : ''}{interimText}</Text> : null}
              </Text>
            </ScrollView>
          ) : (
            <TextInput
              style={{
                flex: 1,
                paddingHorizontal: 24, paddingVertical: 8,
                fontSize: 18, fontFamily: 'Inter_400Regular',
                color: '#1c1917', lineHeight: 30,
                textAlignVertical: 'top',
              }}
              value={content}
              onChangeText={setContent}
              multiline
              autoFocus
            />
          )}
          <TagPicker selected={editTags} onChange={setEditTags} />
          <KeyboardDismissButton />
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
