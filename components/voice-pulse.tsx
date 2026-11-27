import { useEffect, useState } from 'react';
import { View, Pressable, ActivityIndicator, useWindowDimensions } from 'react-native';
import * as Haptics from 'expo-haptics';
import Animated, {
  Easing, SharedValue, interpolateColor, runOnJS, useAnimatedStyle, useFrameCallback, useReducedMotion, useSharedValue, withSpring, withTiming,
} from 'react-native-reanimated';
import { Feather, Ionicons } from '@expo/vector-icons';
import { COLORS } from '@/constants/colors';

const BAR_COUNT = 30;
const BAR_WIDTH = 2;
const MIN_BAR = 2; // at silence a bar is a round dot
const MAX_BAR = 27; // 20% shorter than before (was 34)
const SAMPLE_MS = 100; // how often the wave scrolls by one bar

function WaveBar({ index, history, live }: { index: number; history: SharedValue<number[]>; live?: SharedValue<number> }) {
  const style = useAnimatedStyle(() => {
    const level = live ? live.value : history.value[index] ?? 0;
    const target = MIN_BAR + level * (MAX_BAR - MIN_BAR);
    return {
      // Committed bars glide to their new height over exactly one scroll step
      // instead of snapping, so the wave flows rather than jumps. The live
      // bar is set directly so it reacts to your voice with no lag.
      height: live ? target : withTiming(target, { duration: SAMPLE_MS, easing: Easing.linear }),
      backgroundColor: interpolateColor(level, [0.05, 0.3], ['#c4b9b0', '#57534e']),
    };
  });
  return <Animated.View style={[{ width: BAR_WIDTH, borderRadius: BAR_WIDTH / 2 }, style]} />;
}

// A scrolling record of how loud you've been: speech shows up as tall bars
// travelling left, silence as a line of dots. The newest (rightmost) bar is
// live — it follows your voice every frame, rising almost instantly and
// falling more slowly — and is committed into the scrolling history every
// SAMPLE_MS. Everything runs on the UI thread; the mic level is a shared value.
export function LiveWaveform({ amplitude }: { amplitude: SharedValue<number> }) {
  const history = useSharedValue<number[]>(new Array(BAR_COUNT - 1).fill(0));
  const live = useSharedValue(0);
  const elapsed = useSharedValue(0);

  useFrameCallback(info => {
    'worklet';
    const target = amplitude.value;
    live.value += (target - live.value) * (target > live.value ? 0.8 : 0.22);
    elapsed.value += info.timeSincePreviousFrame ?? 16;
    if (elapsed.value >= SAMPLE_MS) {
      elapsed.value = 0;
      const next = history.value.slice(1);
      next.push(live.value);
      history.value = next;
    }
  });

  return (
    <View style={{ flex: 1, height: MAX_BAR, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      {Array.from({ length: BAR_COUNT - 1 }, (_, i) => <WaveBar key={i} index={i} history={history} />)}
      <WaveBar index={BAR_COUNT - 1} history={history} live={live} />
    </View>
  );
}

const BUTTON = 44;
// The resting mic is a little bigger, and a solid icon rather than an outline.
const IDLE_BUTTON = 52;
// When open, the white pill is taller than the single button, so the controls
// sit comfortably inside its curved ends instead of crowding them.
const PILL_HEIGHT = 64;
const PILL_PADDING = 10;
const buttonShadow = {
  shadowColor: '#1c1917', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.08, shadowRadius: 4, elevation: 2,
};

// Dictation control. Idle: a single mic button. Tap it and the button springs
// open into the live bar: cancel (discard what you just dictated) slides out to
// the left, stop (keep it) to the right, and the waveform ripples in between.
// Stopping reverses it back into the single button. While open it is 70% of
// the screen wide, centred.
export function VoiceMicControl({
  isRecording,
  connecting,
  amplitude,
  onStart,
  onStop,
  onCancel,
  offline,
  failed,
}: {
  isRecording: boolean;
  connecting: boolean;
  amplitude: SharedValue<number>;
  onStart: () => void;
  onStop: () => void;
  onCancel: () => void;
  // Known to be offline: skip the opening animation, the message is about to show.
  offline?: boolean;
  // Starting failed: close again.
  failed?: boolean;
}) {
  const { width: windowWidth } = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  const wide = Math.round(windowWidth * 0.7);
  const half = wide / 2;

  // Open as soon as it's tapped, without waiting for the recorder to report in,
  // so the animation answers the tap. Real state takes over once recording.
  const [pending, setPending] = useState(false);
  const open = isRecording || pending;
  const [waveMounted, setWaveMounted] = useState(isRecording);
  useEffect(() => { if (isRecording) setPending(false); }, [isRecording]);
  useEffect(() => { if (failed) setPending(false); }, [failed]);
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => setPending(false), 2500); // never stay open without a recording
    return () => clearTimeout(t);
  }, [pending]);

  const progress = useSharedValue(open ? 1 : 0);
  useEffect(() => {
    if (open) {
      setWaveMounted(true);
      progress.value = reduceMotion
        ? withTiming(1, { duration: 150 })
        : withSpring(1, { damping: 11, stiffness: 190, mass: 0.8 });
    } else {
      progress.value = withTiming(0, { duration: reduceMotion ? 120 : 260, easing: Easing.out(Easing.cubic) }, finished => {
        if (finished) runOnJS(setWaveMounted)(false); // stop the waveform's frame loop once it is hidden
      });
    }
  }, [open, reduceMotion, progress]);

  const pillStyle = useAnimatedStyle(() => {
    const height = IDLE_BUTTON + (PILL_HEIGHT - IDLE_BUTTON) * progress.value;
    return {
      width: IDLE_BUTTON + (wide - IDLE_BUTTON) * progress.value,
      height,
      borderRadius: height / 2,
    };
  });
  const micStyle = useAnimatedStyle(() => {
    const p = Math.min(1, Math.max(0, progress.value));
    return { opacity: 1 - Math.min(1, p * 1.6), transform: [{ scale: 1 - p * 0.7 }] };
  });
  const cancelStyle = useAnimatedStyle(() => {
    const p = Math.max(0, progress.value);
    return { opacity: Math.min(1, p * 1.6), transform: [{ translateX: -(half - PILL_PADDING - (BUTTON - 4) / 2) * p }, { scale: p }] };
  });
  const stopStyle = useAnimatedStyle(() => {
    const p = Math.max(0, progress.value);
    return { opacity: Math.min(1, p * 1.6), transform: [{ translateX: (half - PILL_PADDING - BUTTON / 2) * p }, { scale: p }] };
  });
  const waveStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.max(0, (progress.value - 0.35) / 0.65)),
  }));

  const tap = () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

  return (
    <View style={{ width: wide, height: IDLE_BUTTON, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View
        pointerEvents="none"
        style={[
          { position: 'absolute', backgroundColor: '#ffffff', ...buttonShadow },
          pillStyle,
        ]}
      />

      <Animated.View style={[{ position: 'absolute' }, micStyle]} pointerEvents={open ? 'none' : 'auto'}>
        <Pressable
          onPress={() => { tap(); if (!offline) setPending(true); onStart(); }}
          disabled={connecting}
          accessibilityRole="button"
          accessibilityLabel="Dictate with your voice"
          style={{ width: IDLE_BUTTON, height: IDLE_BUTTON, borderRadius: IDLE_BUTTON / 2, alignItems: 'center', justifyContent: 'center' }}>
          {connecting
            ? <ActivityIndicator color="#a8a29e" size="small" />
            : <Ionicons name="mic" size={26} color={COLORS.primary} />}
        </Pressable>
      </Animated.View>

      <Animated.View style={[{ position: 'absolute', width: wide - (PILL_PADDING * 2 + (BUTTON - 4) + BUTTON + 28), height: MAX_BAR }, waveStyle]} pointerEvents="none">
        {waveMounted ? <LiveWaveform amplitude={amplitude} /> : null}
      </Animated.View>

      <Animated.View style={[{ position: 'absolute' }, cancelStyle]} pointerEvents={isRecording ? 'auto' : 'none'}>
        <Pressable
          onPress={() => { tap(); onCancel(); }}
          accessibilityRole="button"
          accessibilityLabel="Cancel dictation"
          style={{
            width: BUTTON - 4, height: BUTTON - 4, borderRadius: (BUTTON - 4) / 2,
            backgroundColor: '#ffffff', alignItems: 'center', justifyContent: 'center', ...buttonShadow,
          }}>
          <Feather name="x" size={18} color="#57534e" />
        </Pressable>
      </Animated.View>

      <Animated.View style={[{ position: 'absolute' }, stopStyle]} pointerEvents={isRecording ? 'auto' : 'none'}>
        <Pressable
          onPress={() => { tap(); onStop(); }}
          accessibilityRole="button"
          accessibilityLabel="Stop recording"
          style={{
            width: BUTTON, height: BUTTON, borderRadius: BUTTON / 2,
            backgroundColor: COLORS.primary, alignItems: 'center', justifyContent: 'center', ...buttonShadow,
          }}>
          <View style={{ width: 14, height: 14, borderRadius: 3, backgroundColor: '#ffffff' }} />
        </Pressable>
      </Animated.View>
    </View>
  );
}
