import { useState, useEffect, useRef, useMemo } from 'react';
import { View, Text, ScrollView, Pressable, ActivityIndicator, TextInput, Keyboard } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Feather, Ionicons } from '@expo/vector-icons';
import { supabase } from '@/lib/supabase';
import { WarmBackground } from '@/components/warm-background';
import { type DigestInsights } from '@/components/digest-insights';
import { MonthlyReportView } from '@/components/monthly-report-view';
import { buildReport, computeMonthStats, loadFeelingCounts, loadMonthEntries, type FeelingCount, type InsightsWithReport, type MonthStats } from '@/lib/monthly-report';
import { currentUserId, newEntryId, queueEntry, syncPendingEntries } from '@/lib/offline-entries';
import { DigestAsk, type DigestAskHandle } from '@/components/digest-ask';
import { posthog } from '@/lib/posthog';
import { trackReflectionViewed } from '@/lib/analytics';

type MonthlyDigest = {
  id: string;
  content: string;
  month_start: string;
  rating: 'up' | 'down' | null;
  seen_at: string | null;
  feedback_comment: string | null;
  insights: DigestInsights | null;
};

const PAGE = '#F6EFE6';

function formatMonth(dateStr: string) {
  const date = new Date(`${dateStr}T00:00:00`);
  return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

type ReflectionSection = { title: string | null; paragraphs: string[] };

function parseReflectionSections(content: string): ReflectionSection[] {
  const sections: ReflectionSection[] = [];
  let current: ReflectionSection = { title: null, paragraphs: [] };

  for (const block of content.split(/\n\s*\n/).map(value => value.trim()).filter(Boolean)) {
    if (block.startsWith('## ')) {
      if (current.title || current.paragraphs.length) sections.push(current);
      current = { title: block.slice(3).trim(), paragraphs: [] };
    } else {
      current.paragraphs.push(block);
    }
  }
  if (current.title || current.paragraphs.length) sections.push(current);
  return sections;
}

export default function MonthlyDigestScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [digest, setDigest] = useState<MonthlyDigest | null>(null);
  const [loading, setLoading] = useState(true);
  const [rating, setRating] = useState<'up' | 'down' | null>(null);
  const [ratingLoading, setRatingLoading] = useState(false);
  const [showFeedbackBox, setShowFeedbackBox] = useState(false);
  const [feedbackComment, setFeedbackComment] = useState('');
  const [feedbackSent, setFeedbackSent] = useState(false);
  const askRef = useRef<DigestAskHandle>(null);
  const scrollRef = useRef<ScrollView>(null);
  const [stats, setStats] = useState<MonthStats | null>(null);
  const [feelings, setFeelings] = useState<FeelingCount[]>([]);
  const insets = useSafeAreaInsets();
  // The words currently highlighted in the reflection, for "Ask about this".
  const [selection, setSelection] = useState<{ key: string; text: string } | null>(null);

  // Each paragraph is read-only text that can still be selected, which is what
  // lets the words under the highlighter be read back (Text can't report that).
  function handleSelection(key: string, plain: string, sel: { start: number; end: number }) {
    const text = plain.slice(sel.start, sel.end).trim();
    if (text.length < 2) {
      // Only clear a selection that belongs to this paragraph, so one paragraph
      // letting go can't wipe a new selection made in another.
      setSelection(current => (current?.key === key ? null : current));
    } else {
      setSelection({ key, text });
    }
  }

  useEffect(() => {
    async function fetchDigest() {
      const { data, error } = await supabase
        .from('monthly_digests')
        .select('*')
        .eq('id', id)
        .single();
      if (error) console.log('Monthly digest fetch error:', error.message);
      if (data) {
        setDigest(data);
        setRating(data.rating ?? null);
        trackReflectionViewed({ type: 'monthly', firstView: !data.seen_at });
        if (!data.seen_at) {
          const { error: seenErr } = await supabase
            .from('monthly_digests')
            .update({ seen_at: new Date().toISOString() })
            .eq('id', id);
          if (seenErr) console.warn('Failed to mark monthly digest seen:', seenErr.message);
        }
      }
      setLoading(false);
    }
    fetchDigest();
  }, [id]);

  // The numbers come from the person's own entries for that month, so they are
  // right for older reflections too. If they cannot be loaded the rest still shows.
  useEffect(() => {
    if (!digest) return;
    let cancelled = false;
    (async () => {
      const entries = await loadMonthEntries(digest.month_start);
      if (cancelled) return;
      setStats(computeMonthStats(digest.month_start, entries));
      const counts = await loadFeelingCounts(entries.map(e => e.id)).catch(() => []);
      if (!cancelled) setFeelings(counts);
    })();
    return () => { cancelled = true; };
  }, [digest]);

  const report = useMemo(
    () => (digest ? buildReport(digest.insights as InsightsWithReport, parseReflectionSections(digest.content)) : null),
    [digest],
  );

  // A win said out loud or typed becomes an ordinary journal entry tagged "Win".
  async function saveWin(text: string): Promise<boolean> {
    try {
      const userId = await currentUserId();
      if (!userId) return false;
      await queueEntry({
        id: newEntryId(),
        user_id: userId,
        content: text,
        created_at: new Date().toISOString(),
        prompt_theme_id: null,
        tags: [{ name: 'Win', category: 'custom' }],
      });
      syncPendingEntries().catch(() => {});
      posthog?.capture('monthly_win_saved', { length: text.length });
      return true;
    } catch (e) {
      console.warn('Saving a win failed:', e);
      return false;
    }
  }

  async function handleRating(value: 'up' | 'down') {
    const newRating = rating === value ? null : value;
    setRating(newRating);
    setRatingLoading(true);
    const { error } = await supabase
      .from('monthly_digests')
      .update({ rating: newRating })
      .eq('id', id);
    setRatingLoading(false);
    if (!error && newRating) {
      posthog?.capture('digest_rated', { digest_type: 'monthly', rating: newRating });
    }

    if (newRating === 'down') {
      setShowFeedbackBox(true);
    } else {
      setShowFeedbackBox(false);
    }
  }

  async function handleSendFeedback() {
    if (!feedbackComment.trim()) return;
    const { error } = await supabase
      .from('monthly_digests')
      .update({ feedback_comment: feedbackComment.trim() })
      .eq('id', id);
    if (error) { console.warn('Failed to save monthly digest feedback:', error.message); return; }
    setFeedbackSent(true);
  }

  if (loading) {
    return (
      <WarmBackground style={{ alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color="#6D4CAD" />
      </WarmBackground>
    );
  }

  if (!digest) {
    return (
      <WarmBackground style={{ alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: '#a8a29e' }}>Reflection not found.</Text>
      </WarmBackground>
    );
  }

  if (!report) return null;

  return (
    <WarmBackground style={{ backgroundColor: PAGE }}>
      <ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        showsVerticalScrollIndicator={false}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        onScroll={e => askRef.current?.onScroll(e.nativeEvent.contentOffset.y)}
        onScrollBeginDrag={() => askRef.current?.onDragState(true)}
        onScrollEndDrag={() => askRef.current?.onDragState(false)}
        contentContainerStyle={{ paddingTop: insets.top + 4 }}>
        <MonthlyReportView
          report={report}
          stats={stats}
          feelings={feelings}
          monthLabel={formatMonth(digest.month_start)}
          monthName={new Date(`${digest.month_start}T00:00:00`).toLocaleDateString('en-US', { month: 'long' })}
          onBack={() => router.back()}
          onJump={y => scrollRef.current?.scrollTo({ y: Math.max(0, y + insets.top - 4), animated: true })}
          onAsk={quote => askRef.current?.openWithQuote(quote)}
          onSelect={handleSelection}
          onSaveWin={saveWin}
        />

        <View style={{ marginHorizontal: 20, backgroundColor: '#DDEBB5', borderRadius: 28, paddingHorizontal: 22, paddingVertical: 24, alignItems: 'center', gap: 6 }}>
          <Ionicons name="sparkles" size={18} color="#2E3A12" />
          <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 18, color: '#2E3A12', textAlign: 'center' }}>Keep what resonates. Leave the rest.</Text>
          <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#5A6A44', marginTop: 4 }}>Did this feel true to your month?</Text>
          <View style={{ flexDirection: 'row', gap: 12, marginTop: 6 }}>
            {(['up', 'down'] as const).map(value => (
              <Pressable
                key={value}
                onPress={() => handleRating(value)}
                disabled={ratingLoading}
                accessibilityLabel={value === 'up' ? 'Yes, this felt true' : 'No, this missed'}
                style={{
                  width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center',
                  backgroundColor: rating === value ? (value === 'up' ? '#dcfce7' : '#fee2e2') : '#ffffff',
                  borderWidth: 1.5, borderColor: rating === value ? (value === 'up' ? '#22c55e' : '#ef4444') : 'transparent',
                }}>
                <Feather name={value === 'up' ? 'thumbs-up' : 'thumbs-down'} size={18} color="#2E3A12" />
              </Pressable>
            ))}
          </View>

          {showFeedbackBox && !feedbackSent && (
            <View style={{ alignSelf: 'stretch', marginTop: 14, backgroundColor: '#ffffff', borderRadius: 16, padding: 14 }}>
              <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 13, color: '#1c1917', marginBottom: 8 }}>
                Sorry this one missed. What was off?
              </Text>
              <TextInput
                value={feedbackComment}
                onChangeText={setFeedbackComment}
                placeholder="e.g. didn't sound like me, missed what actually mattered this month…"
                placeholderTextColor="#c4b9b0"
                multiline
                style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#292524', lineHeight: 18, backgroundColor: '#f7f4ef', borderRadius: 10, padding: 10, minHeight: 60, marginBottom: 10 }}
              />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Pressable onPress={() => setShowFeedbackBox(false)} style={{ flex: 1, alignItems: 'center', paddingVertical: 10 }}>
                  <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 13, color: '#a8a29e' }}>Skip</Text>
                </Pressable>
                <Pressable
                  onPress={handleSendFeedback}
                  disabled={!feedbackComment.trim()}
                  style={{ flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: 10, backgroundColor: feedbackComment.trim() ? '#6D4CAD' : '#e7e2da' }}>
                  <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 13, color: '#ffffff' }}>Send</Text>
                </Pressable>
              </View>
            </View>
          )}

          {feedbackSent && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 12 }}>
              <Feather name="check-circle" size={13} color="#3F7A3F" />
              <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 12, color: '#3F7A3F' }}>Thanks, that helps.</Text>
            </View>
          )}
        </View>
        {/* Clear space at the end so the ask bar never covers the last card. */}
        <View style={{ height: 120 }} />
      </ScrollView>

      {selection && (
        <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: insets.bottom + 22, alignItems: 'center' }}>
          <Pressable
            onPress={() => {
              askRef.current?.openWithQuote(selection.text);
              Keyboard.dismiss();
              setSelection(null);
            }}
            accessibilityLabel="Ask about the selected words"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: '#292524', borderRadius: 22, paddingHorizontal: 16, paddingVertical: 11 }}>
            <Ionicons name="sparkles" size={15} color="#F5A56B" />
            <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 14, color: '#ffffff' }}>Ask about this</Text>
          </Pressable>
        </View>
      )}
      <DigestAsk ref={askRef} digestId={digest.id} />
    </WarmBackground>
  );
}
