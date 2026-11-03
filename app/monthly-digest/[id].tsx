import { useState, useEffect, useRef } from 'react';
import { View, Text, ScrollView, Pressable, ActivityIndicator, TextInput } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Feather, Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { supabase } from '@/lib/supabase';
import { WarmBackground } from '@/components/warm-background';
import { DigestInsightsPanel, hasInsights, type DigestInsights } from '@/components/digest-insights';
import { BoldText } from '@/components/bold-text';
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

// Full-width bands alternate a colour and white down the page: lavender,
// peach and sage take turns on the coloured ones.
const WHITE = '#ffffff';
const BAND_COLOURS = ['#EFE8FA', '#FDE6DB', '#E3EEDC'];
function bandColour(index: number) {
  return index % 2 === 0 ? BAND_COLOURS[(index / 2) % BAND_COLOURS.length] : WHITE;
}

// How far a finger may drift while holding a paragraph before it counts as a scroll.
const HOLD_SLOP = 14;
const HOLD_MS = 400;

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

function sectionStyle(title: string | null) {
  if (title?.toLowerCase().includes('pattern')) return { icon: 'repeat' as const, color: '#6D4CAD', background: '#F3EDFC' };
  if (title?.toLowerCase().includes('pursuit')) return { icon: 'compass' as const, color: '#C2410C', background: '#FDE6DB' };
  return { icon: 'sun' as const, color: '#B07A37', background: '#FDF1D7' };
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
  // The paragraph held down for "Ask about this".
  const [selected, setSelected] = useState<string | null>(null);

  // Holding a paragraph is read from raw touches. Pressable's own long press
  // gives up as soon as a real finger drifts a few points, which is nearly always.
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdOrigin = useRef<{ x: number; y: number } | null>(null);
  const holdFired = useRef(false);
  function cancelHold() {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    holdOrigin.current = null;
  }
  function startHold(key: string, x: number, y: number) {
    cancelHold();
    holdFired.current = false;
    holdOrigin.current = { x, y };
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      holdFired.current = true;
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      setSelected(key);
    }, HOLD_MS);
  }
  function moveHold(x: number, y: number) {
    const origin = holdOrigin.current;
    if (origin && Math.hypot(x - origin.x, y - origin.y) > HOLD_SLOP) cancelHold();
  }
  function endHold() {
    cancelHold();
  }
  useEffect(() => cancelHold, []);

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

  const sections = parseReflectionSections(digest.content);
  const showInsights = hasInsights(digest.insights);
  const firstSectionBand = showInsights ? 1 : 0;
  const feedbackBand = firstSectionBand + sections.length;
  const feedbackBg = bandColour(feedbackBand);

  return (
    <WarmBackground style={{ backgroundColor: WHITE }}>
      {/* Header */}
      <View style={{ paddingHorizontal: 24, paddingTop: 60, paddingBottom: 14 }}>
        <Pressable onPress={() => router.back()} style={{ alignSelf: 'flex-start', padding: 5, marginBottom: 17 }}>
          <Feather name="arrow-left" size={22} color="#374151" />
        </Pressable>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, marginBottom: 7 }}>
          <View style={{ width: 35, height: 35, borderRadius: 18, backgroundColor: '#E5D8F5', alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ fontSize: 18 }}>🌙</Text>
          </View>
          <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 10, letterSpacing: 1.3, textTransform: 'uppercase', color: '#6D4CAD' }}>
            Your monthly reflection
          </Text>
        </View>
        <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 30, lineHeight: 37, color: '#1c1917' }}>{formatMonth(digest.month_start)}</Text>
        <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 21, color: '#78716c', marginTop: 7 }}>
          A gentle look at what this month held for you.
        </Text>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        showsVerticalScrollIndicator={false}
        keyboardDismissMode="on-drag"
        scrollEventThrottle={16}
        onScroll={e => askRef.current?.onScroll(e.nativeEvent.contentOffset.y)}
        onScrollBeginDrag={() => askRef.current?.onDragState(true)}
        onScrollEndDrag={() => askRef.current?.onDragState(false)}
        contentContainerStyle={{ paddingTop: 8 }}>
        {showInsights && (
          <View style={{ backgroundColor: bandColour(0), paddingHorizontal: 20, paddingTop: 22, paddingBottom: 24 }}>
            <DigestInsightsPanel insights={digest.insights} flat />
          </View>
        )}
        {sections.map((section, sectionIndex) => {
          const band = bandColour(firstSectionBand + sectionIndex);
          const tinted = band !== WHITE;
          // The peach highlight for a held paragraph would vanish on a peach band.
          const highlight = band === '#FDE6DB' ? '#F6C7AA' : '#FBE3D3';
          const style = sectionStyle(section.title);
          const isPatterns = section.title?.toLowerCase().includes('pattern');
          return (
            <View key={`${sectionIndex}-${section.title ?? 'reflection'}`} style={{ backgroundColor: band, paddingHorizontal: 20, paddingTop: 22, paddingBottom: 0 }}>
              {sectionIndex === 0 && (
                <>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, marginBottom: 4 }}>
                    <Feather name="coffee" size={14} color="#B07A37" />
                    <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 12, color: '#8a7a6f' }}>
                      Take your time with this one
                    </Text>
                  </View>
                  <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 11, color: '#a8a29e', marginBottom: 18 }}>
                    Press and hold a paragraph to ask about it
                  </Text>
                </>
              )}
              {section.title && (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 13 }}>
                  <View style={{ width: 27, height: 27, borderRadius: 14, backgroundColor: tinted ? '#ffffff' : style.background, alignItems: 'center', justifyContent: 'center' }}>
                    <Feather name={style.icon} size={13} color={style.color} />
                  </View>
                  <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 12, color: style.color, letterSpacing: 0.2 }}>
                    {section.title}
                  </Text>
                </View>
              )}
                {section.paragraphs.map((paragraph, paragraphIndex) => {
                  const isBullet = paragraph.startsWith('•') || paragraph.startsWith('- ');
                  const body = isBullet ? paragraph.replace(/^[•-]\s*/, '') : paragraph;
                  const leadParagraph = sectionIndex === 0 && paragraphIndex === 0;
                  const paragraphKey = `${sectionIndex}-${paragraphIndex}`;
                  const isSelected = selected === paragraphKey;
                  return (
                    <Pressable
                      key={`${paragraphIndex}-${body.slice(0, 16)}`}
                      onPress={() => { if (!holdFired.current) setSelected(null); }} // lifting the finger after a hold is not a tap
                      onTouchStart={e => startHold(paragraphKey, e.nativeEvent.pageX, e.nativeEvent.pageY)}
                      onTouchMove={e => moveHold(e.nativeEvent.pageX, e.nativeEvent.pageY)}
                      onTouchEnd={endHold}
                      onTouchCancel={cancelHold}
                      style={{ paddingBottom: 22 }}>
                      <View style={{
                        flexDirection: 'row', alignItems: 'flex-start', gap: 11,
                        marginHorizontal: -8, paddingHorizontal: 8, marginVertical: -5, paddingVertical: 5, borderRadius: 12,
                        backgroundColor: isSelected ? highlight : 'transparent',
                      }}>
                        <View style={{ width: isBullet ? 8 : 7, height: isBullet ? 8 : 7, borderRadius: 4, marginTop: leadParagraph ? 10 : 8, backgroundColor: leadParagraph ? '#6D4CAD' : (isPatterns ? '#6D4CAD' : '#D9C8B6') }} />
                        <BoldText
                          text={body}
                          style={{ flex: 1, fontFamily: leadParagraph ? 'Inter_500Medium' : 'Inter_400Regular', fontSize: leadParagraph ? 19 : 16.5, lineHeight: leadParagraph ? 29 : 27, color: '#292524', letterSpacing: 0.05 }}
                        />
                      </View>
                      {isSelected && (
                        <Pressable
                          onPress={() => {
                            askRef.current?.openWithQuote(body.replace(/\*\*/g, ''));
                            setSelected(null);
                          }}
                          accessibilityLabel="Ask about this paragraph"
                          style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 12, backgroundColor: '#292524', borderRadius: 18, paddingHorizontal: 13, paddingVertical: 8 }}>
                          <Ionicons name="sparkles" size={14} color="#F5A56B" />
                          <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 13, color: '#ffffff' }}>Ask about this</Text>
                        </Pressable>
                      )}
                    </Pressable>
                  );
                })}
            </View>
          );
        })}

        <View style={{ backgroundColor: feedbackBg, paddingHorizontal: 20, paddingTop: 26, paddingBottom: 26 }}>
          <View style={{ alignItems: 'center', paddingBottom: 18 }}>
            <Text style={{ fontSize: 17 }}>✦</Text>
            <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 12, color: '#8a7a6f', marginTop: 5 }}>
              Keep what resonates. Leave the rest.
            </Text>
          </View>
        {/* Rating */}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, marginBottom: 13 }}>
          <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 12, color: '#8a7a6f' }}>Did this feel true to your month?</Text>
          <Pressable
            onPress={() => handleRating('up')}
            disabled={ratingLoading}
            style={{
              width: 36,
              height: 36,
              borderRadius: 18,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: rating === 'up' ? '#dcfce7' : '#ffffff',
              borderWidth: 1.5,
              borderColor: rating === 'up' ? '#22c55e' : 'transparent',
            }}>
            <Text style={{ fontSize: 16 }}>👍</Text>
          </Pressable>
          <Pressable
            onPress={() => handleRating('down')}
            disabled={ratingLoading}
            style={{
              width: 36,
              height: 36,
              borderRadius: 18,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: rating === 'down' ? '#fee2e2' : '#ffffff',
              borderWidth: 1.5,
              borderColor: rating === 'down' ? '#ef4444' : 'transparent',
            }}>
            <Text style={{ fontSize: 16 }}>👎</Text>
          </Pressable>
        </View>

        {/* Downvote feedback */}
        {showFeedbackBox && !feedbackSent && (
          <View style={{
            marginBottom: 12, backgroundColor: '#ffffff', borderRadius: 14, padding: 14,
            shadowColor: '#1c1917', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 4, elevation: 1,
          }}>
            <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 13, color: '#1c1917', marginBottom: 8 }}>
              Sorry this one missed. What was off?
            </Text>
            <TextInput
              value={feedbackComment}
              onChangeText={setFeedbackComment}
              placeholder="e.g. didn't sound like me, missed what actually mattered this month…"
              placeholderTextColor="#c4b9b0"
              multiline
              style={{
                fontFamily: 'Inter_400Regular', fontSize: 13, color: '#292524', lineHeight: 18,
                backgroundColor: '#f7f4ef', borderRadius: 10, padding: 10, minHeight: 60, marginBottom: 10,
              }}
            />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Pressable
                onPress={() => setShowFeedbackBox(false)}
                style={{ flex: 1, alignItems: 'center', paddingVertical: 10 }}>
                <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 13, color: '#a8a29e' }}>Skip</Text>
              </Pressable>
              <Pressable
                onPress={handleSendFeedback}
                disabled={!feedbackComment.trim()}
                style={{
                  flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: 10,
                  backgroundColor: feedbackComment.trim() ? '#6D4CAD' : '#e7e2da',
                }}>
                <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 13, color: '#ffffff' }}>Send</Text>
              </Pressable>
            </View>
          </View>
        )}

        {feedbackSent && (
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
            <Feather name="check-circle" size={13} color="#3F7A3F" />
            <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 12, color: '#3F7A3F' }}>Thanks — that helps.</Text>
          </View>
        )}
        </View>
        {/* Clear space under the last band so the ask button never covers it. */}
        <View style={{ backgroundColor: WHITE, height: 110 }} />
      </ScrollView>

      <DigestAsk ref={askRef} digestId={digest.id} />
    </WarmBackground>
  );
}
