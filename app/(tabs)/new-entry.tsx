import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, KeyboardAvoidingView, Platform, Keyboard, BackHandler } from 'react-native';
import { router, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { supabase } from '@/lib/supabase';
import { SelectedTag } from '@/components/tag-picker';
import { EntryComposer, Dictation } from '@/components/entry-composer';
import { DraftBanner } from '@/components/draft-banner';
import { WarmBackground } from '@/components/warm-background';
import { COLORS } from '@/constants/colors';
import { useLiveTranscription } from '@/hooks/use-live-transcription';
import { cancelTodaysReminderOccurrencesIfJournaled } from '@/lib/reminder-notifications';
import { posthog } from '@/lib/posthog';
import { trackEntryTagged } from '@/lib/analytics';
import { consumeReminderAttribution } from '@/lib/reminder-attribution';
import { posthogLogs } from '@/lib/posthog-logs';
import { clearDraft, currentUserId, loadDraft, newEntryId, queueEntry, saveDraft, syncPendingEntries } from '@/lib/offline-entries';
import { setLastSavedEntry } from '@/lib/last-saved-entry';

function getTodayLabel() {
  return new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

// The writing prompt shown above the writing area on a new entry (not used when
// editing an existing one).
function PromptSlot({
  activeThemeId, setActiveThemeId, nightThemeId, prompts, promptIndex, setPromptIndex,
}: {
  activeThemeId: string | null; setActiveThemeId: (v: string | null) => void;
  nightThemeId: string | null; prompts: string[]; promptIndex: number; setPromptIndex: (fn: (i: number) => number) => void;
}) {
  if (activeThemeId && prompts.length > 0) {
    return (
      <View style={{
        marginHorizontal: 24, marginTop: 12, backgroundColor: '#FDE6DB', borderRadius: 16,
        paddingHorizontal: 18, paddingTop: 14, paddingBottom: 14,
      }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Feather name="edit-3" size={13} color={COLORS.primary} />
            <Text style={{ fontSize: 10, fontFamily: 'Inter_600SemiBold', letterSpacing: 1.2, textTransform: 'uppercase', color: COLORS.primary }}>
              Prompt
            </Text>
          </View>
          <Pressable onPress={() => setActiveThemeId(null)} hitSlop={8}>
            <Feather name="x" size={16} color={COLORS.primaryDark} />
          </Pressable>
        </View>
        <Text style={{ fontSize: 16, fontFamily: 'Inter_500Medium', color: '#292524', lineHeight: 24, marginBottom: 10 }}>
          {prompts[promptIndex]}
        </Text>
        {prompts.length > 1 && (
          <Pressable
            onPress={() => setPromptIndex(i => (i + 1) % prompts.length)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start' }}>
            <Text style={{ fontSize: 12, fontFamily: 'Inter_600SemiBold', color: COLORS.primary }}>Next prompt</Text>
            <Feather name="arrow-right" size={12} color={COLORS.primary} />
          </Pressable>
        )}
      </View>
    );
  }
  if (!activeThemeId && nightThemeId) {
    return (
      <Pressable
        onPress={() => setActiveThemeId(nightThemeId)}
        style={{
          flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start',
          marginHorizontal: 24, marginTop: 12,
          backgroundColor: '#f0ebe3', borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8,
        }}>
        <Feather name="edit-3" size={13} color="#78716c" />
        <Text style={{ fontSize: 12, fontFamily: 'Inter_500Medium', color: '#78716c' }}>Use a prompt</Text>
      </Pressable>
    );
  }
  return null;
}

// ---------- Screen ----------

export default function NewEntryScreen() {
  const { themeId: deepLinkThemeId, seed } = useLocalSearchParams<{ themeId?: string; seed?: string }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [content, setContent] = useState(seed ? `${seed}\n\n` : '');
  const [tags, setTags] = useState<SelectedTag[]>([]);
  const [nightThemeId, setNightThemeId] = useState<string | null>(null);
  const [activeThemeId, setActiveThemeId] = useState<string | null>(deepLinkThemeId ?? null);
  const [prompts, setPrompts] = useState<string[]>([]);
  const [promptIndex, setPromptIndex] = useState(0);


  // Dictation appends speech onto whatever was already typed. `base` is the
  // text as it stood when recording started; each finalized phrase replaces
  // the session transcript, so base + transcript is always the full content.
  const dictationBaseRef = useRef('');
  const live = useLiveTranscription({
    analyticsSurface: 'new_entry',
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

  // This screen lives inside the (tabs) navigator, which keeps tab screens
  // mounted across visits instead of unmounting them — so without this, the
  // previous entry's text/tags/transcript would still be sitting here the
  // next time this tab is opened. Reset on every focus instead.
  // Whatever was being written is kept on the phone, so closing the app or
  // leaving this screen never loses it; saving clears it.
  const skipDraftRef = useRef(false);
  // The draft as it was loaded, so reopening the screen doesn't count as an
  // edit and keep pushing back the day it expires.
  const loadedDraftRef = useRef('');
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [clearedDraft, setClearedDraft] = useState<{ content: string; savedAt: string } | null>(null);
  useFocusEffect(
    useCallback(() => {
      skipDraftRef.current = false;
      loadedDraftRef.current = '';
      setDraftSavedAt(null);
      setClearedDraft(null);
      setError('');
      setContent(seed ? `${seed}\n\n` : '');
      setTags([]);
      setActiveThemeId(deepLinkThemeId ?? null);
      setPromptIndex(0);
      if (!seed) {
        loadDraft().then(draft => {
          if (!draft || skipDraftRef.current) return;
          loadedDraftRef.current = draft.content;
          setContent(draft.content);
          setDraftSavedAt(draft.savedAt);
        });
      }
    }, [seed, deepLinkThemeId])
  );

  useEffect(() => {
    const t = setTimeout(() => {
      if (!skipDraftRef.current && content !== loadedDraftRef.current) saveDraft(content);
    }, 600);
    return () => clearTimeout(t);
  }, [content]);

  useEffect(() => {
    supabase
      .from('reminders')
      .select('prompt_theme_id')
      .not('prompt_theme_id', 'is', null)
      .limit(1)
      .then(({ data }) => {
        if (data && data.length > 0) setNightThemeId(data[0].prompt_theme_id);
      });
  }, []);

  useEffect(() => {
    if (!activeThemeId) { setPrompts([]); return; }
    supabase
      .from('theme_prompts')
      .select('prompt_text')
      .eq('theme_id', activeThemeId)
      .order('sort_order', { ascending: true })
      .then(({ data }) => {
        setPrompts((data ?? []).map(p => p.prompt_text));
        setPromptIndex(0);
      });
  }, [activeThemeId]);

  // Leaving the screen (or tab) mid-dictation shouldn't leave the mic open.
  const liveRef = useRef(live);
  liveRef.current = live;
  useFocusEffect(
    useCallback(() => () => { if (liveRef.current.isRecording) liveRef.current.stop(); }, [])
  );

  // The latest text, readable after awaits (dictation lands a moment after stop).
  const contentRef = useRef(content);
  contentRef.current = content;

  // Leaving with something written just saves it as an entry; it can be
  // deleted from the entry afterwards. Leaving an empty page just leaves.
  const leaveRef = useRef<() => void>(() => {});
  leaveRef.current = async function leave() {
    if (loading) return;
    if (live.isRecording) {
      await live.stop();
      await new Promise(r => setTimeout(r, 60));
    }
    // Leaving just saves quietly and goes home; the next-steps screen is for
    // someone who pressed Save.
    if (contentRef.current.trim()) await handleSave({ leaving: true });
    else router.replace('/(tabs)');
  };
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => { leaveRef.current(); return true; });
      return () => sub.remove();
    }, [])
  );

  function startFresh() {
    setClearedDraft({ content, savedAt: draftSavedAt ?? new Date().toISOString() });
    skipDraftRef.current = false;
    loadedDraftRef.current = '';
    setContent('');
    setDraftSavedAt(null);
    clearDraft();
  }

  function undoStartFresh() {
    if (!clearedDraft) return;
    loadedDraftRef.current = '';
    setContent(clearedDraft.content);
    setDraftSavedAt(clearedDraft.savedAt);
    setClearedDraft(null);
  }

  async function handleSave(options?: { leaving?: boolean }) {
    setError('');
    const finalContent = contentRef.current.trim();
    if (!finalContent) { setError('Add something before saving.'); return; }
    setLoading(true);

    // The entry is written to the phone first, so it saves instantly and
    // survives having no signal; it uploads in the background.
    const userId = await currentUserId();
    if (!userId) { setError('Please sign in again to save.'); setLoading(false); return; }

    skipDraftRef.current = true;
    const savedId = newEntryId();
    const savedAt = new Date().toISOString();
    try {
      await queueEntry({
        id: savedId,
        user_id: userId,
        content: finalContent,
        created_at: savedAt,
        prompt_theme_id: activeThemeId,
        tags: tags.map(t => ({ name: t.name, category: t.category })),
      });
    } catch {
      skipDraftRef.current = false;
      setError("Couldn't save to this phone. Check that it has free storage and try again.");
      setLoading(false);
      return;
    }
    await clearDraft();
    syncPendingEntries();

    // Only after the entry is actually saved — cancel today's reminder(s)
    // for skip_if_journaled, not before, so a save that fails partway
    // through still leaves the reminder in place.
    cancelTodaysReminderOccurrencesIfJournaled();

    const wordCount = finalContent.split(/\s+/).length;
    const usedPrompt = Boolean(activeThemeId);
    posthog?.capture('journal_entry_created', {
      word_count: wordCount,
      tag_count: tags.length,
      used_prompt: usedPrompt,
      from_reminder: consumeReminderAttribution(),
    });
    trackEntryTagged({ surface: 'new_entry', added: tags, totalTags: tags.length });
    posthogLogs.info('Journal entry saved', {
      word_count: wordCount,
      tag_count: tags.length,
      used_prompt: usedPrompt,
    });

    setLoading(false);
    if (options?.leaving) {
      router.replace('/(tabs)');
    } else {
      setLastSavedEntry({ id: savedId, content: finalContent, createdAt: savedAt });
      router.replace('/entry-saved');
    }
  }

  const hasContent = content.trim().length > 0 && !live.isRecording;

  return (
    <WarmBackground>
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>

      {/* Header */}
      <View style={{
        flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
        paddingHorizontal: 24, paddingTop: 64, paddingBottom: 12,
      }}>
        <Pressable onPress={() => leaveRef.current()} style={{ padding: 4 }}>
          <Feather name="arrow-left" size={22} color="#78716c" />
        </Pressable>
        <Pressable
          onPress={() => handleSave()}
          disabled={loading || !hasContent}
          style={{
            backgroundColor: hasContent ? COLORS.primary : '#e7e5e4',
            borderRadius: 20, paddingHorizontal: 20, paddingVertical: 8,
          }}>
          {loading
            ? <ActivityIndicator color="white" size="small" />
            : <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 14, color: hasContent ? '#ffffff' : '#a8a29e' }}>Save</Text>}
        </Pressable>
      </View>

      <View style={{ paddingHorizontal: 24, paddingBottom: 4 }}>
        <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#a8a29e' }}>
          {getTodayLabel()}
        </Text>
      </View>

      <DraftBanner
        savedAt={draftSavedAt && content.trim() ? draftSavedAt : null}
        cleared={Boolean(clearedDraft && !content.trim())}
        onStartFresh={startFresh}
        onUndo={undoStartFresh}
      />

      {error ? (
        <View style={{ marginHorizontal: 24, marginTop: 8, backgroundColor: '#fff1f0', borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10 }}>
          <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#ef4444' }}>{error}</Text>
        </View>
      ) : null}

      <EntryComposer
        content={content} setContent={setContent}
        tags={tags} setTags={setTags}
        topSlot={
          <PromptSlot
            activeThemeId={activeThemeId} setActiveThemeId={setActiveThemeId}
            nightThemeId={nightThemeId} prompts={prompts} promptIndex={promptIndex} setPromptIndex={setPromptIndex}
          />
        }
        dictation={{
          isRecording: live.isRecording, connecting: live.connecting, interimText: live.interimText, error: live.error, errorKind: live.errorKind, offline: live.offline,
          dismissError: live.dismissError, noticeAction: live.noticeAction,
          amplitude: live.amplitude, start: startDictation, stop: stopDictation, cancel: cancelDictation,
        } satisfies Dictation}
      />
    </KeyboardAvoidingView>
    </WarmBackground>
  );
}
