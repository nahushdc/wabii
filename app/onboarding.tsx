import { useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, Pressable, ActivityIndicator, KeyboardAvoidingView, Platform } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import DateTimePicker from '@react-native-community/datetimepicker';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, {
  ZoomIn, FadeInDown, FadeInUp,
  useSharedValue, useAnimatedStyle, withSequence, withTiming, withDelay,
} from 'react-native-reanimated';
import { supabase } from '@/lib/supabase';
import { WarmBackground } from '@/components/warm-background';
import { registerForPushNotifications } from '@/lib/notifications';
import { COLORS } from '@/constants/colors';
import { useLiveTranscription } from '@/hooks/use-live-transcription';
import { useSetOnboardingComplete } from './_layout';
import { posthog } from '@/lib/posthog';

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

// Tappable starters, not exclusive categories — tapping one inserts that
// phrase into the open field rather than "selecting" it, so the field stays
// the source of truth and people can edit/extend from there.
const REASON_STARTERS = [
  "It's hard to sit with my emotions",
  'I want to understand myself better',
  "I'm going through something and need to process it",
  'I just want a place to vent',
  'My therapist recommended journaling',
];

type TimeAnswer = 'daily' | 'few_weekly' | 'weekly' | 'monthly' | 'rarely';

// How often they sit with their own thoughts and feelings, most often first.
const TIME_OPTIONS: { value: TimeAnswer; label: string }[] = [
  { value: 'daily', label: 'Every day' },
  { value: 'few_weekly', label: 'A few times a week' },
  { value: 'weekly', label: 'About once a week' },
  { value: 'monthly', label: 'About once a month' },
  { value: 'rarely', label: 'Rarely or never' },
];

// Those who already do it most weeks get the "you've got a rhythm" screen; the rest get the reasons to start.
const HAS_RHYTHM: TimeAnswer[] = ['daily', 'few_weekly'];

const VALUE_PROPS = [
  { title: 'Get it out', description: 'Type it, talk it, or say it out loud.', chipBg: COLORS.primaryLight, haloBg: '#FBE3D3' },
  { title: 'Reflect with AI', description: 'Get insights on what you write.', chipBg: COLORS.primaryDark, haloBg: '#F4C7AC' },
  { title: 'A more self-aware you', description: 'The result of showing up.', chipBg: '#9A3412', haloBg: '#E9C2AA' },
] as const;

const INITIAL_REMINDERS = [
  { icon: 'sunrise', hour: 8, minute: 0, label: 'Morning reflection', message: 'Start your day with a little reflection ☀️' },
  { icon: 'sun', hour: 13, minute: 0, label: 'Midday pause', message: 'Take a moment to pause 🌿' },
  { icon: 'moon', hour: 21, minute: 0, label: 'Evening check-in', message: 'How was your day? 🌙' },
];

function WelcomeCTA({ onPress, label }: { onPress: () => void; label: string }) {
  // A single gentle settle after it arrives — not a repeating pulse, which
  // read as anxious/blinking rather than inviting.
  const scale = useSharedValue(0.97);

  useEffect(() => {
    scale.value = withDelay(950, withSequence(withTiming(1.02, { duration: 260 }), withTiming(1, { duration: 220 })));
  }, []);

  const animatedStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  return (
    <Animated.View entering={FadeInUp.delay(950).springify()} style={animatedStyle}>
      <Pressable
        onPress={onPress}
        style={{
          width: '100%', backgroundColor: COLORS.primary, borderRadius: 16, paddingVertical: 16, alignItems: 'center',
          shadowColor: COLORS.primary, shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.25, shadowRadius: 12, elevation: 4,
        }}>
        <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 16, color: '#ffffff' }}>{label}</Text>
      </Pressable>
    </Animated.View>
  );
}

function timeToDate(hour: number, minute: number): Date {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  return d;
}

function formatTime(d: Date) {
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

export default function OnboardingScreen() {
  const { step } = useLocalSearchParams<{ step?: string }>();
  const isValueStep = !step;
  const isNameStep = step === 'name';
  const isReasonsStep = step === 'reasons';
  const isTimeStep = step === 'time';
  const isInsightStep = step === 'insight';
  const [timeAnswer, setTimeAnswer] = useState<TimeAnswer | null>(null);

  // Funnel names: no step parameter is the welcome screen; step=welcome is the
  // final reminders screen (reached from the insight screen).
  const funnelStep = !step ? 'welcome' : step === 'welcome' ? 'reminders' : step;
  useEffect(() => {
    posthog?.capture('onboarding_step_viewed', { step: funnelStep });
    if (funnelStep === 'insight') posthog?.capture('onboarding_insight_viewed');
  }, [funnelStep]);
  const reasonUsedVoiceRef = useRef(false);
  const reasonStarterCountRef = useRef(0);
  const [loading, setLoading] = useState(false);
  const [finishingAction, setFinishingAction] = useState<'enable' | 'skip' | null>(null);
  const [name, setName] = useState('');
  const [reasonText, setReasonText] = useState('');
  const [reasonsSaving, setReasonsSaving] = useState(false);
  const dictationBaseRef = useRef('');
  const { isRecording: isDictatingReason, connecting: reasonDictationConnecting, interimText: reasonInterimText, error: reasonDictationError, start: startReasonDictation, stop: stopReasonDictation } = useLiveTranscription({
    onFinalTranscript: (sessionTranscript) => {
      const base = dictationBaseRef.current;
      setReasonText(`${base}${base && sessionTranscript ? ' ' : ''}${sessionTranscript}`.trim());
    },
  });
  const [reminders, setReminders] = useState(() => INITIAL_REMINDERS.map(r => ({ ...r })));
  const [selectedReminders, setSelectedReminders] = useState<Set<number>>(new Set([0, 1, 2]));
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const setOnboardingComplete = useSetOnboardingComplete();

  async function saveName() {
    const trimmed = name.trim();
    if (trimmed) {
      setLoading(true);
      const { error: nameErr } = await supabase.auth.updateUser({ data: { full_name: trimmed } });
      setLoading(false);
      posthog?.capture('onboarding_name_saved', { has_name: true, saved: !nameErr });
    }
    router.replace('/onboarding?step=reasons');
  }

  function insertReasonStarter(phrase: string) {
    reasonStarterCountRef.current += 1;
    setReasonText(prev => {
      const trimmed = prev.trim();
      if (!trimmed) return phrase;
      const needsPeriod = !/[.!?]$/.test(trimmed);
      return `${trimmed}${needsPeriod ? '.' : ''} ${phrase}`;
    });
  }

  async function startReasonMic() {
    reasonUsedVoiceRef.current = true;
    dictationBaseRef.current = reasonText;
    await startReasonDictation();
  }

  async function saveReasons() {
    const text = reasonText.trim();
    if (text) {
      setReasonsSaving(true);
      let saved = false;
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        // email is required if this upsert ever has to INSERT (no row yet for
        // this id) — a bare {id, signup_reason} payload can't satisfy that.
        const { error: reasonErr } = await supabase.from('users').upsert({ id: user.id, email: user.email, signup_reason: text });
        saved = !reasonErr;
      }
      setReasonsSaving(false);
      // Only how they answered is recorded, never the words.
      posthog?.capture('onboarding_reasons_saved', {
        input_method: reasonUsedVoiceRef.current ? 'voice' : reasonStarterCountRef.current > 0 ? 'starter' : 'typed',
        starter_count: reasonStarterCountRef.current,
        character_count: text.length,
        saved,
      });
    }
    router.replace('/onboarding?step=time');
  }

  function toggleReminder(index: number) {
    setSelectedReminders(prev => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  function setReminderTime(index: number, time: Date) {
    setReminders(prev => prev.map((r, i) => (i === index ? { ...r, hour: time.getHours(), minute: time.getMinutes() } : r)));
  }

  async function finish(withReminders: boolean, withPermission: boolean, action: 'enable' | 'skip') {
    setLoading(true);
    setFinishingAction(action);
    let savedOk = false;
    const reminderCount = withReminders ? selectedReminders.size : 0;
    posthog?.capture('onboarding_reminders_set', {
      enabled: withReminders && reminderCount > 0,
      reminder_count: reminderCount,
      // Asked for here; whether the person allowed it is not checked at this point.
      notification_permission: withPermission ? 'requested' : 'not_requested',
    });

    const save = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      if (withReminders && selectedReminders.size > 0) {
        const rows = Array.from(selectedReminders).map(i => {
          const r = reminders[i];
          return {
            user_id: user.id,
            hour: r.hour,
            minute: r.minute,
            message: r.message,
            skip_if_journaled: true,
            days_of_week: ALL_DAYS,
            enabled: true,
          };
        });
        await supabase.from('reminders').insert(rows);
      }
      // email is required if this upsert ever has to INSERT (no row yet for
      // this id) — a bare {id, onboarding_complete} payload can't satisfy that.
      const { error: upsertErr } = await supabase.from('users').upsert({ id: user.id, email: user.email, onboarding_complete: true });
      if (upsertErr) console.warn('Failed to persist onboarding_complete:', upsertErr.message);
      else savedOk = true;
      // Push permission involves a native prompt the user may not respond to
      // right away — don't block finishing onboarding on it.
      if (withPermission) registerForPushNotifications(user.id);
    };

    try {
      // However this fails or however long it takes, onboarding must not get
      // stuck — cap the wait and move on regardless.
      const timeout = new Promise<void>((_, reject) => setTimeout(() => reject(new Error('timeout')), 6000));
      await Promise.race([save(), timeout]);
    } catch (e) {
      console.log('Onboarding finish error:', e);
    } finally {
      setLoading(false);
      setFinishingAction(null);
      posthog?.capture('onboarding_completed', {
        saved: savedOk,
        reminders_enabled: withReminders,
        reminder_count: withReminders ? selectedReminders.size : 0,
      });
      setOnboardingComplete(true);
      router.replace('/(tabs)');
    }
  }

  if (isValueStep) {
    return (
      <WarmBackground>
        {/* Soft ambient glow — sets a calmer, safer tone than a flat background */}
        <LinearGradient
          colors={['rgba(232,93,44,0.16)', 'rgba(232,93,44,0)']}
          style={{ position: 'absolute', top: -100, left: -80, width: 280, height: 280, borderRadius: 140 }}
        />
        <LinearGradient
          colors={['rgba(154,52,18,0.10)', 'rgba(154,52,18,0)']}
          style={{ position: 'absolute', bottom: -60, right: -100, width: 260, height: 260, borderRadius: 130 }}
        />

        <View style={{ flex: 1, justifyContent: 'center', paddingHorizontal: 32 }}>
          <Animated.Text
            entering={FadeInDown.delay(150).duration(450).springify()}
            style={{ fontFamily: 'Inter_700Bold', fontSize: 27, color: '#1c1917', marginBottom: 10, textAlign: 'center' }}>
            A place to think out loud
          </Animated.Text>
          <Animated.Text
            entering={FadeInDown.delay(280).duration(450).springify()}
            style={{ fontFamily: 'Inter_400Regular', fontSize: 15, color: '#8a7a6f', textAlign: 'center', lineHeight: 23, marginBottom: 32 }}>
            Vent, rant, ramble, or reflect — however it comes out.
          </Animated.Text>

          <View style={{ marginBottom: 20 }}>
            {VALUE_PROPS.map((v, i) => (
              <Animated.View
                key={v.title}
                entering={FadeInDown.delay(450 + i * 150).duration(450).springify()}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 16, marginBottom: i < VALUE_PROPS.length - 1 ? 24 : 0 }}>
                <Animated.View
                  entering={ZoomIn.delay(550 + i * 150).duration(400).springify()}
                  style={{
                    width: 46, height: 46, borderRadius: 23, backgroundColor: v.haloBg,
                    alignItems: 'center', justifyContent: 'center',
                  }}>
                  <View style={{
                    width: 32, height: 32, borderRadius: 16, backgroundColor: v.chipBg,
                    alignItems: 'center', justifyContent: 'center',
                  }}>
                    <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 14, color: '#ffffff' }}>{i + 1}</Text>
                  </View>
                </Animated.View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 15, color: '#1c1917', marginBottom: 2 }}>{v.title}</Text>
                  <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#a8a29e', lineHeight: 19 }}>{v.description}</Text>
                </View>
              </Animated.View>
            ))}
          </View>

          <WelcomeCTA onPress={() => { posthog?.capture('onboarding_welcome_continued'); router.push('/onboarding?step=name'); }} label="Come on in" />
        </View>
      </WarmBackground>
    );
  }

  if (isNameStep) {
    return (
      <WarmBackground>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 }}>
          <Text style={{ fontSize: 48, marginBottom: 20 }}>👋</Text>
          <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 26, color: '#1c1917', marginBottom: 12, textAlign: 'center' }}>
            What should we call you?
          </Text>
          <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 15, color: '#78716c', textAlign: 'center', lineHeight: 23, marginBottom: 32 }}>
            We'll use this to personalize your experience.
          </Text>
          <TextInput
            style={{
              backgroundColor: '#ffffff', borderRadius: 14, paddingHorizontal: 16, paddingVertical: 14,
              fontFamily: 'Inter_400Regular', fontSize: 16, color: '#1c1917', width: '100%', marginBottom: 20,
              shadowColor: '#1c1917', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.04, shadowRadius: 4, elevation: 1,
            }}
            placeholder="Your name"
            placeholderTextColor="#c4b9b0"
            value={name}
            onChangeText={setName}
            autoCapitalize="words"
            autoFocus
            returnKeyType="done"
            onSubmitEditing={saveName}
          />
          <Pressable
            onPress={saveName}
            disabled={loading || !name.trim()}
            style={{
              backgroundColor: name.trim() ? COLORS.primary : '#e7e5e4',
              borderRadius: 16, paddingVertical: 16, alignItems: 'center', marginBottom: 14, width: '100%',
            }}>
            {loading
              ? <ActivityIndicator color="white" />
              : <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 16, color: '#ffffff' }}>Continue</Text>}
          </Pressable>
          <Pressable onPress={() => { posthog?.capture('onboarding_step_skipped', { step: 'name' }); router.replace('/onboarding?step=reasons'); }} disabled={loading}>
            <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 14, color: '#a8a29e' }}>Skip for now</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
      </WarmBackground>
    );
  }

  if (isReasonsStep) {
    const canContinue = reasonText.trim().length > 0;
    return (
      <WarmBackground>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View style={{ flex: 1, justifyContent: 'center', paddingHorizontal: 28 }}>
          <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 24, color: '#1c1917', marginBottom: 20, textAlign: 'center' }}>
            What made you feel like downloading this app?
          </Text>

          {(reasonDictationError) ? (
            <View style={{ backgroundColor: '#fff1f0', borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10, marginBottom: 12 }}>
              <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#ef4444' }}>{reasonDictationError}</Text>
            </View>
          ) : null}

          <View style={{
            backgroundColor: '#ffffff', borderRadius: 16, padding: 16, minHeight: 130, marginBottom: 14,
            shadowColor: '#1c1917', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 4, elevation: 1,
          }}>
            {isDictatingReason ? (
              <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 16, color: '#1c1917', lineHeight: 24 }}>
                {reasonText}
                {reasonInterimText ? <Text style={{ color: '#a8a29e' }}>{reasonText ? ' ' : ''}{reasonInterimText}</Text> : null}
              </Text>
            ) : (
              <TextInput
                style={{ fontFamily: 'Inter_400Regular', fontSize: 16, color: '#1c1917', lineHeight: 24, minHeight: 70, textAlignVertical: 'top' }}
                placeholder="e.g. It's hard to sit with my emotions, and I don't have anyone to talk to about it."
                placeholderTextColor="#c4b9b0"
                value={reasonText}
                onChangeText={setReasonText}
                multiline
              />
            )}

            <Pressable
              onPress={isDictatingReason ? stopReasonDictation : startReasonMic}
              disabled={reasonDictationConnecting}
              style={{
                alignSelf: 'flex-end', marginTop: 8,
                width: 40, height: 40, borderRadius: 20,
                backgroundColor: isDictatingReason ? '#ef4444' : reasonDictationConnecting ? '#e7e5e4' : '#f7f4ef',
                alignItems: 'center', justifyContent: 'center',
              }}>
              {reasonDictationConnecting
                ? <ActivityIndicator size="small" color="#a8a29e" />
                : <Feather name={isDictatingReason ? 'square' : 'mic'} size={17} color={isDictatingReason ? '#ffffff' : '#78716c'} />}
            </Pressable>
          </View>

          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
            {REASON_STARTERS.map(phrase => (
              <Pressable
                key={phrase}
                onPress={() => insertReasonStarter(phrase)}
                disabled={isDictatingReason}
                style={{
                  backgroundColor: '#ffffff', borderRadius: 20, paddingHorizontal: 13, paddingVertical: 8,
                  shadowColor: '#1c1917', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.04, shadowRadius: 3, elevation: 1,
                }}>
                <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 12.5, color: '#78716c' }}>{phrase}</Text>
              </Pressable>
            ))}
          </View>

          <Pressable
            onPress={saveReasons}
            disabled={reasonsSaving || !canContinue}
            style={{
              backgroundColor: canContinue ? COLORS.primary : '#e7e5e4',
              borderRadius: 16, paddingVertical: 16, alignItems: 'center', marginTop: 4, marginBottom: 14, width: '100%',
            }}>
            {reasonsSaving
              ? <ActivityIndicator color="white" />
              : <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 16, color: '#ffffff' }}>Continue</Text>}
          </Pressable>
          <Pressable onPress={() => { posthog?.capture('onboarding_step_skipped', { step: 'reasons' }); router.replace('/onboarding?step=time'); }} disabled={reasonsSaving} style={{ alignSelf: 'center' }}>
            <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 14, color: '#a8a29e' }}>Skip for now</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
      </WarmBackground>
    );
  }

  if (isTimeStep) {
    return (
      <WarmBackground>
        <View style={{ flex: 1, paddingHorizontal: 28, paddingTop: 64, paddingBottom: 40 }}>
          <Pressable onPress={() => { posthog?.capture('onboarding_step_back', { from_step: 'time' }); router.replace('/onboarding?step=reasons'); }} hitSlop={10} style={{ alignSelf: 'flex-start', padding: 4 }}>
            <Feather name="arrow-left" size={22} color="#374151" />
          </Pressable>
          <View style={{ flex: 1, justifyContent: 'center' }}>
            <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 24, color: '#1c1917', lineHeight: 31, marginBottom: 8 }}>
              How often do you sit with your own thoughts and feelings?
            </Text>
            <View style={{ height: 16 }} />
            {TIME_OPTIONS.map(opt => {
              const selected = timeAnswer === opt.value;
              return (
                <Pressable
                  key={opt.value}
                  onPress={() => setTimeAnswer(opt.value)}
                  style={{
                    backgroundColor: selected ? '#FDE6DB' : '#ffffff',
                    borderWidth: 1.5, borderColor: selected ? COLORS.primary : 'transparent',
                    borderRadius: 16, paddingVertical: 17, paddingHorizontal: 18, marginBottom: 10,
                  }}>
                  <Text style={{ fontFamily: selected ? 'Inter_600SemiBold' : 'Inter_500Medium', fontSize: 15, color: '#1c1917' }}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Pressable
            onPress={() => { posthog?.capture('onboarding_time_selected', { time_answer: timeAnswer }); router.replace('/onboarding?step=insight'); }}
            disabled={!timeAnswer}
            style={{
              backgroundColor: timeAnswer ? COLORS.primary : '#e7e5e4',
              borderRadius: 16, paddingVertical: 16, alignItems: 'center', width: '100%',
            }}>
            <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 16, color: '#ffffff' }}>Continue</Text>
          </Pressable>
        </View>
      </WarmBackground>
    );
  }

  if (isInsightStep) {
    const needsNudge = !timeAnswer || !HAS_RHYTHM.includes(timeAnswer);
    return (
      <WarmBackground>
        <View style={{ flex: 1, paddingHorizontal: 28, paddingTop: 64, paddingBottom: 40 }}>
          <Pressable onPress={() => { posthog?.capture('onboarding_step_back', { from_step: 'insight' }); router.replace('/onboarding?step=time'); }} hitSlop={10} style={{ alignSelf: 'flex-start', padding: 4 }}>
            <Feather name="arrow-left" size={22} color="#374151" />
          </Pressable>
          <View style={{ flex: 1, justifyContent: 'center' }}>
            {needsNudge ? (
              <>
                <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 14, color: '#78716c', marginBottom: 8 }}>
                  Why it's worth showing up
                </Text>
                <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 72, color: COLORS.primary, lineHeight: 78 }}>56%</Text>
                <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 24, color: '#1c1917', lineHeight: 31, marginTop: 10, marginBottom: 16 }}>
                  said their mental health improved after a month of journaling
                </Text>
                <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 15, color: '#78716c', lineHeight: 23 }}>
                  In a trial of adults with anxiety symptoms, compared with 31% who didn't journal. They wrote for 15 minutes, three times a week. A regular time makes that easier to keep up.
                </Text>
                <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12, color: '#a8a29e', lineHeight: 17, marginTop: 14 }}>
                  A small study of adults. Smyth et al., JMIR Mental Health, 2018.
                </Text>
              </>
            ) : (
              <>
                <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 28, color: '#1c1917', lineHeight: 36, marginBottom: 16 }}>
                  You've got a rhythm
                </Text>
                <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 15, color: '#78716c', lineHeight: 23 }}>
                  A light nudge on busy days keeps it going. Add one if you like. It's easy to change later.
                </Text>
              </>
            )}
          </View>
          <Pressable
            onPress={() => router.replace('/onboarding?step=welcome')}
            style={{ backgroundColor: COLORS.primary, borderRadius: 16, paddingVertical: 16, alignItems: 'center', width: '100%' }}>
            <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 16, color: '#ffffff' }}>
              {needsNudge ? 'Set my reminders' : 'Add a nudge'}
            </Text>
          </Pressable>
          {!needsNudge && (
            <Pressable
              onPress={() => finish(false, false, 'skip')}
              disabled={loading}
              style={{ alignSelf: 'center', paddingTop: 16 }}>
              {finishingAction === 'skip'
                ? <ActivityIndicator size="small" color="#a8a29e" />
                : <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 14, color: '#a8a29e' }}>Skip</Text>}
            </Pressable>
          )}
        </View>
      </WarmBackground>
    );
  }

  return (
    <WarmBackground>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 }}>
        <Text style={{ fontSize: 44, marginBottom: 16 }}>🌿</Text>
        <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 24, color: '#1c1917', marginBottom: 10, textAlign: 'center' }}>
          Build the habit
        </Text>
        <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 14, color: '#78716c', textAlign: 'center', lineHeight: 21, marginBottom: 24 }}>
          Pick the times that fit your day. Tap any to adjust it, or remove ones you don't need.
        </Text>

        <View style={{ width: '100%', marginBottom: 24 }}>
          {reminders.map((r, i) => {
            const selected = selectedReminders.has(i);
            const isEditing = editingIndex === i;
            return (
              <Pressable
                key={r.label}
                onPress={() => toggleReminder(i)}
                style={{
                  backgroundColor: '#ffffff', borderRadius: 16, marginBottom: 10,
                  shadowColor: '#1c1917', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 4, elevation: 1,
                }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                    <View style={{
                      width: 36, height: 36, borderRadius: 18, backgroundColor: '#FDE6DB',
                      alignItems: 'center', justifyContent: 'center',
                    }}>
                      <Feather name={r.icon as any} size={16} color={COLORS.primary} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 14, color: '#1c1917', marginBottom: 2 }}>{r.label}</Text>
                      <Pressable
                        onPress={() => setEditingIndex(isEditing ? null : i)}
                        hitSlop={6}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start' }}>
                        <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 12, color: COLORS.primary }}>
                          {formatTime(timeToDate(r.hour, r.minute))}
                        </Text>
                        <Feather name="edit-2" size={10} color={COLORS.primary} />
                      </Pressable>
                    </View>
                  </View>
                  <View
                    style={{
                      width: 22, height: 22, borderRadius: 7,
                      alignItems: 'center', justifyContent: 'center',
                      backgroundColor: selected ? COLORS.primary : 'transparent',
                      borderWidth: 1.5, borderColor: selected ? COLORS.primary : '#d6d0c8',
                    }}>
                    {selected && <Feather name="check" size={13} color="#ffffff" />}
                  </View>
                </View>

                {isEditing && (
                  <View style={{ borderTopWidth: 1, borderTopColor: '#f5f0eb', paddingBottom: 8 }}>
                    <DateTimePicker
                      value={timeToDate(r.hour, r.minute)}
                      mode="time"
                      display="spinner"
                      themeVariant="light"
                      textColor="#1c1917"
                      onChange={(_, selected) => { if (selected) setReminderTime(i, selected); }}
                    />
                    <Pressable
                      onPress={() => setEditingIndex(null)}
                      style={{ alignSelf: 'center', paddingHorizontal: 20, paddingVertical: 8 }}>
                      <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 14, color: COLORS.primary }}>Done</Text>
                    </Pressable>
                  </View>
                )}
              </Pressable>
            );
          })}
        </View>

        <Pressable
          onPress={() => finish(true, true, 'enable')}
          disabled={loading}
          style={{ backgroundColor: COLORS.primary, borderRadius: 16, paddingVertical: 16, alignItems: 'center', width: '100%' }}>
          {finishingAction === 'enable'
            ? <ActivityIndicator color="white" />
            : <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 16, color: '#ffffff' }}>Enable notifications</Text>}
        </Pressable>
        <Pressable
          onPress={() => finish(false, false, 'skip')}
          disabled={loading}
          style={{ paddingVertical: 14, paddingHorizontal: 24 }}>
          {finishingAction === 'skip'
            ? <ActivityIndicator size="small" color="#a8a29e" />
            : <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 14, color: '#a8a29e' }}>Not now</Text>}
        </Pressable>
      </View>
    </WarmBackground>
  );
}
