import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable, ScrollView, AccessibilityInfo, Alert, useWindowDimensions } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { G, Path, Circle, Text as SvgText } from 'react-native-svg';
import Animated, {
  Easing, cancelAnimation, runOnJS, useAnimatedProps, useAnimatedReaction, useReducedMotion, useSharedValue, withDelay, withTiming,
} from 'react-native-reanimated';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import * as Haptics from 'expo-haptics';
import { Feather } from '@expo/vector-icons';
import { useFonts } from 'expo-font';
import { Fraunces_500Medium } from '@expo-google-fonts/fraunces';
import {
  EMOTION_CORES, INK, WHEEL_BACKGROUND, pickDescription, pickForTagName, tagNameFor, tint, type EmotionPick,
} from '@/lib/emotions';
import { addTagsToEntry, getEntryEmotionNames, removeTagsFromEntry } from '@/lib/offline-entries';
import { setLoggedEmotions } from '@/lib/last-saved-entry';

// Name your emotions: a half wheel on the left edge of the screen. Spin the
// core ring, open a feeling, pick up to three words. Measurements are for a
// 390-wide screen and scale with the width.

const BASE_WIDTH = 390;
const CENTER_Y_SHARE = 496 / 844;
const RADII = { hub: 40, coreIn: 46, coreOut: 120, midIn: 124, midOut: 218, specIn: 222, specOut: 382 };
const MAX_PICKS = 3;
const DONE_PILL = '#2B2440';
const HUB_BORDER = '#CFC7BA';
const CORE_COUNT = EMOTION_CORES.length;
const CORE_STEP = 360 / CORE_COUNT;

const AnimatedG = Animated.createAnimatedComponent(G);

function point(cx: number, cy: number, r: number, deg: number) {
  const t = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(t), cy + r * Math.sin(t)] as const;
}

// A slice of a ring between two angles (clockwise from 3 o'clock, y pointing down).
function sectorPath(cx: number, cy: number, inner: number, outer: number, from: number, to: number) {
  const [x1, y1] = point(cx, cy, outer, from);
  const [x2, y2] = point(cx, cy, outer, to);
  const [x3, y3] = point(cx, cy, inner, to);
  const [x4, y4] = point(cx, cy, inner, from);
  const large = Math.abs(to - from) > 180 ? 1 : 0;
  const f = (n: number) => Math.round(n * 100) / 100;
  return `M${f(x1)} ${f(y1)} A${outer} ${outer} 0 ${large} 1 ${f(x2)} ${f(y2)} L${f(x3)} ${f(y3)} A${inner} ${inner} 0 ${large} 0 ${f(x4)} ${f(y4)} Z`;
}

const mod = (n: number, m: number) => ((n % m) + m) % m;

function coreIndexAt(rotation: number) {
  'worklet';
  return (((Math.round(-rotation / CORE_STEP) % CORE_COUNT) + CORE_COUNT) % CORE_COUNT);
}

// A segment that fades and grows out from the centre of the wheel when it appears.
function GrowIn({ delay, cx, cy, instant, children }: { delay: number; cx: number; cy: number; instant: boolean; children: React.ReactNode }) {
  const progress = useSharedValue(instant ? 1 : 0);
  useEffect(() => {
    if (!instant) progress.set(withDelay(delay, withTiming(1, { duration: 260, easing: Easing.out(Easing.cubic) })));
  }, [delay, instant, progress]);
  const animatedProps = useAnimatedProps(() => ({
    opacity: progress.value,
    scale: 0.88 + 0.12 * progress.value,
    originX: cx,
    originY: cy,
  }));
  return <AnimatedG animatedProps={animatedProps}>{children}</AnimatedG>;
}

export default function EmotionWheelScreen() {
  const { entryId } = useLocalSearchParams<{ entryId?: string }>();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  const [fontsLoaded] = useFonts({ Fraunces_500Medium });

  const s = width / BASE_WIDTH;
  const cx = 0;
  const cy = height * CENTER_Y_SHARE;
  const R = useMemo(() => ({
    hub: RADII.hub * s, coreIn: RADII.coreIn * s, coreOut: RADII.coreOut * s,
    midIn: RADII.midIn * s, midOut: RADII.midOut * s, specIn: RADII.specIn * s, specOut: RADII.specOut * s,
  }), [s]);

  // ----- state -----
  const [selectedCore, setSelectedCore] = useState<number | null>(null);
  const [selectedMid, setSelectedMid] = useState<number | null>(null);
  const [spinning, setSpinning] = useState(false);
  const [picks, setPicks] = useState<EmotionPick[]>([]);
  const [initialNames, setInitialNames] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [screenReader, setScreenReader] = useState(false);
  const rotation = useSharedValue(0);

  // Latest values for the tap handler, which runs from a gesture callback.
  const live = useRef({ selectedCore, selectedMid, spinning, picks });
  live.current = { selectedCore, selectedMid, spinning, picks };

  useEffect(() => {
    AccessibilityInfo.isScreenReaderEnabled().then(setScreenReader);
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setScreenReader);
    return () => sub.remove();
  }, []);

  // Feelings already on the entry start out picked.
  useEffect(() => {
    if (!entryId) return;
    let alive = true;
    getEntryEmotionNames(entryId).then(names => {
      if (!alive || !names) return;
      const known = names
        .map(name => ({ name, pick: pickForTagName(name) }))
        .filter((x): x is { name: string; pick: EmotionPick } => x.pick !== null)
        .slice(0, MAX_PICKS);
      setInitialNames(known.map(x => x.name));
      setPicks(known.map(x => x.pick));
    });
    return () => { alive = false; };
  }, [entryId]);

  // ----- spinning -----
  const tick = useCallback(() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {}); }, []);

  const finishSpin = useCallback((index: number) => {
    setSpinning(false);
    setSelectedCore(previous => {
      if (previous !== index) setSelectedMid(null); // a new core clears the mid choice
      return index;
    });
  }, []);

  // A light tap each time a core slides across the active position.
  useAnimatedReaction(
    () => coreIndexAt(rotation.value),
    (index, previous) => {
      if (previous !== null && index !== previous) runOnJS(tick)();
    },
  );

  function spinTo(index: number) {
    const current = rotation.get();
    const delta = mod(-index * CORE_STEP - current + 180, 360) - 180; // the short way round
    const target = current + delta;
    setSpinning(false);
    setSelectedCore(previous => {
      if (previous !== index) setSelectedMid(null);
      return index;
    });
    cancelAnimation(rotation);
    if (reduceMotion) rotation.set(target);
    else rotation.set(withTiming(target, { duration: 550, easing: Easing.bezier(0.2, 0.8, 0.2, 1) }));
  }

  // ----- taps -----
  function handleTap(x: number, y: number) {
    const { selectedCore: core, selectedMid: mid, spinning: busy, picks: current } = live.current;
    const dx = x - cx;
    const dy = y - cy;
    const r = Math.hypot(dx, dy);
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;

    if (r >= R.coreIn && r <= R.coreOut) {
      spinTo(Math.floor(mod(angle - rotation.get() + CORE_STEP / 2, 360) / CORE_STEP));
      return;
    }
    if (busy || core === null || angle < -90 || angle > 90) return;
    const mids = EMOTION_CORES[core].mids;

    if (r >= R.midIn && r <= R.midOut) {
      const index = Math.min(mids.length - 1, Math.floor((angle + 90) / (180 / mids.length)));
      setSelectedMid(index);
      return;
    }
    if (mid !== null && r >= R.specIn && r <= R.specOut) {
      const span = 180 / mids.length;
      const start = -90 + mid * span;
      const slot = Math.min(2, Math.floor((angle - start) / (span / 3)));
      if (angle < start || angle > start + span) return;
      const word = mids[mid].words[slot];
      const pick: EmotionPick = { coreId: EMOTION_CORES[core].id, midId: mids[mid].id, wordId: word.id };
      const has = current.some(p => p.wordId === pick.wordId && p.midId === pick.midId && p.coreId === pick.coreId);
      if (has) setPicks(current.filter(p => !(p.wordId === pick.wordId && p.midId === pick.midId && p.coreId === pick.coreId)));
      else if (current.length < MAX_PICKS) {
        Haptics.selectionAsync().catch(() => {});
        setPicks([...current, pick]);
      }
    }
  }

  // ----- gestures -----
  const startRotation = useSharedValue(0);
  const startRadius = useSharedValue(0);
  const dragging = useSharedValue(false);
  const { coreIn, coreOut } = R;
  const instant = reduceMotion;

  const pan = Gesture.Pan()
    .minDistance(4)
    .onBegin(event => {
      const r = Math.hypot(event.x - cx, event.y - cy);
      const onCore = r >= coreIn && r <= coreOut;
      dragging.set(onCore);
      if (onCore) {
        cancelAnimation(rotation);
        startRotation.set(rotation.get());
        startRadius.set(Math.max(r, 60 * s));
      }
    })
    .onStart(() => {
      if (dragging.get()) runOnJS(setSpinning)(true);
    })
    .onUpdate(event => {
      if (!dragging.get()) return;
      rotation.set(startRotation.get() + (event.translationY / startRadius.get()) * (180 / Math.PI));
    })
    .onEnd(event => {
      if (!dragging.get()) return;
      dragging.set(false);
      const projected = rotation.get() + (event.velocityY / startRadius.get()) * (180 / Math.PI) * 0.12;
      const target = Math.round(projected / CORE_STEP) * CORE_STEP;
      const index = coreIndexAt(target);
      if (instant) {
        rotation.set(target);
        runOnJS(finishSpin)(index);
      } else {
        rotation.set(withTiming(target, { duration: 550, easing: Easing.bezier(0.2, 0.8, 0.2, 1) }, finished => {
          if (finished) runOnJS(finishSpin)(index);
        }));
      }
    });

  const tap = Gesture.Tap()
    .maxDistance(10)
    .onEnd((event, success) => {
      if (success) runOnJS(handleTap)(event.x, event.y);
    });

  const gesture = Gesture.Race(pan, tap);

  const coreProps = useAnimatedProps(() => ({ rotation: rotation.value, originX: cx, originY: cy }));

  // ----- geometry, built once per screen size -----
  const corePaths = useMemo(() => EMOTION_CORES.map((_, i) => ({
    d: sectorPath(cx, cy, R.coreIn, R.coreOut, i * CORE_STEP - CORE_STEP / 2, i * CORE_STEP + CORE_STEP / 2),
    label: point(cx, cy, (R.coreIn + R.coreOut) / 2, i * CORE_STEP),
  })), [cy, R]);

  const core = selectedCore !== null ? EMOTION_CORES[selectedCore] : null;
  const midPaths = useMemo(() => {
    if (selectedCore === null) return [];
    const mids = EMOTION_CORES[selectedCore].mids;
    const span = 180 / mids.length;
    return mids.map((m, j) => {
      const from = -90 + j * span;
      return { d: sectorPath(cx, cy, R.midIn, R.midOut, from, from + span), label: point(cx, cy, (R.midIn + R.midOut) / 2, from + span / 2), angle: from + span / 2 };
    });
  }, [selectedCore, cy, R]);

  const specificPaths = useMemo(() => {
    if (selectedCore === null || selectedMid === null) return [];
    const mids = EMOTION_CORES[selectedCore].mids;
    const span = 180 / mids.length;
    const start = -90 + selectedMid * span;
    return [0, 1, 2].map(k => {
      const from = start + (k * span) / 3;
      const to = from + span / 3;
      return { d: sectorPath(cx, cy, R.specIn, R.specOut, from, to), label: point(cx, cy, (R.specIn + R.specOut) / 2, (from + to) / 2), angle: (from + to) / 2 };
    });
  }, [selectedCore, selectedMid, cy, R]);

  const isPicked = (coreId: string, midId: string, wordId: string) =>
    picks.some(p => p.coreId === coreId && p.midId === midId && p.wordId === wordId);

  // ----- saving -----
  const pickNames = picks.map(tagNameFor);
  const removedNames = initialNames.filter(name => !pickNames.includes(name));
  const addedPicks = picks.filter(p => !initialNames.includes(tagNameFor(p)));
  const canSave = picks.length > 0 || removedNames.length > 0;

  async function save() {
    if (saving) return;
    if (!entryId) { router.back(); return; }
    setSaving(true);
    const removedOk = await removeTagsFromEntry(entryId, removedNames);
    const addedOk = await addTagsToEntry(entryId, addedPicks.map(p => ({ name: tagNameFor(p), category: 'emotion', core: p.coreId, mid: p.midId })));
    setSaving(false);
    if (!removedOk || !addedOk) {
      Alert.alert("Couldn't save your feelings", 'Check your connection and try again.');
      return;
    }
    setLoggedEmotions(entryId, pickNames);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    router.back();
  }

  const headingFont = fontsLoaded ? 'Fraunces_500Medium' : undefined;

  // ----- screen reader version: a plain list, since a spinning wheel can't be used with one -----
  if (screenReader) {
    return (
      <View style={{ flex: 1, backgroundColor: WHEEL_BACKGROUND }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingTop: insets.top + 12, paddingBottom: 12 }}>
          <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Back" hitSlop={10}>
            <Feather name="arrow-left" size={22} color={INK} />
          </Pressable>
          <Text accessibilityRole="header" style={{ flex: 1, fontFamily: headingFont, fontSize: 26, lineHeight: 32, fontWeight: '500', color: INK }}>Name what you&apos;re feeling</Text>
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 120 }}>
          {EMOTION_CORES.map(c => c.mids.map(m => m.words.map(w => {
            const pick: EmotionPick = { coreId: c.id, midId: m.id, wordId: w.id };
            const on = isPicked(c.id, m.id, w.id);
            const full = !on && picks.length >= MAX_PICKS;
            return (
              <Pressable
                key={`${c.id}-${m.id}-${w.id}`}
                accessibilityRole="button"
                accessibilityLabel={pickDescription(pick)}
                accessibilityState={{ selected: on, disabled: full }}
                onPress={() => setPicks(current => (on ? current.filter(p => !(p.coreId === c.id && p.midId === m.id && p.wordId === w.id)) : current.length < MAX_PICKS ? [...current, pick] : current))}
                style={{ minHeight: 44, justifyContent: 'center', paddingVertical: 6 }}>
                <Text style={{ fontSize: 16, color: INK, fontWeight: on ? '700' : '400' }}>{pickDescription(pick)}</Text>
              </Pressable>
            );
          })))}
        </ScrollView>
        {canSave && <DonePill picks={picks} onPress={save} bottom={Math.max(28, insets.bottom + 8)} />}
      </View>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: WHEEL_BACKGROUND }}>
      <Svg width={width} height={height} style={{ position: 'absolute', top: 0, left: 0 }}>
        {/* The core ring spins; everything in it is drawn once. */}
        <AnimatedG animatedProps={coreProps}>
          {corePaths
            .map((c, i) => ({ ...c, i }))
            .sort((a, b) => Number(a.i === selectedCore) - Number(b.i === selectedCore))
            .map(({ d, label, i }) => {
              const coreDef = EMOTION_CORES[i];
              const on = selectedCore === i;
              const baseAngle = i * CORE_STEP;
              return (
                <G key={coreDef.id}>
                  <Path d={d} fill={on ? coreDef.color : tint(coreDef.color, 0.2)} stroke={on ? INK : WHEEL_BACKGROUND} strokeWidth={on ? 2.5 : 2} />
                  <SvgText x={label[0]} y={label[1] + 4.5} fontSize={13} fontWeight="600" fill={INK} textAnchor="middle" transform={`rotate(${baseAngle} ${label[0]} ${label[1]})`}>
                    {coreDef.label}
                  </SvgText>
                </G>
              );
            })}
        </AnimatedG>

        {/* Hub */}
        <Circle cx={cx} cy={cy} r={R.hub} fill="#FFFFFF" stroke={HUB_BORDER} strokeWidth={1.5} />
        <Circle cx={cx} cy={cy} r={4 * s} fill={INK} />

        {/* Kinds of the chosen feeling */}
        {core && !spinning && midPaths
          .map((m, j) => ({ ...m, j }))
          .sort((a, b) => Number(a.j === selectedMid) - Number(b.j === selectedMid))
          .map(({ d, label, angle, j }) => {
            const on = selectedMid === j;
            const mid = core.mids[j];
            return (
              <GrowIn key={`${core.id}-${mid.id}`} delay={j * 25} cx={cx} cy={cy} instant={instant}>
                <Path d={d} fill={on ? core.color : tint(core.color, 0.55)} stroke={on ? INK : WHEEL_BACKGROUND} strokeWidth={on ? 2.5 : 2} />
                <SvgText x={label[0]} y={label[1] + 4} fontSize={12} fontWeight="500" fill={INK} textAnchor="middle" transform={`rotate(${angle} ${label[0]} ${label[1]})`}>
                  {mid.label}
                </SvgText>
              </GrowIn>
            );
          })}

        {/* Words for the chosen kind */}
        {core && selectedMid !== null && !spinning && specificPaths
          .map((path, k) => ({ ...path, k }))
          .sort((a, b) => Number(isPicked(core.id, core.mids[selectedMid].id, core.mids[selectedMid].words[a.k].id)) - Number(isPicked(core.id, core.mids[selectedMid].id, core.mids[selectedMid].words[b.k].id)))
          .map(({ d, label, angle, k }) => {
          const mid = core.mids[selectedMid];
          const word = mid.words[k];
          const on = isPicked(core.id, mid.id, word.id);
          const dimmed = !on && picks.length >= MAX_PICKS;
          return (
            <GrowIn key={`${core.id}-${mid.id}-${word.id}`} delay={k * 25} cx={cx} cy={cy} instant={instant}>
              <Path d={d} fill={on ? core.color : tint(core.color, 0.75)} stroke={on ? INK : WHEEL_BACKGROUND} strokeWidth={on ? 2.5 : 2} opacity={dimmed ? 0.5 : 1} />
              <SvgText x={label[0]} y={label[1] + 4.5} fontSize={13} fontWeight="500" fill={INK} textAnchor="middle" opacity={dimmed ? 0.5 : 1} transform={`rotate(${angle} ${label[0]} ${label[1]})`}>
                {word.label}
              </SvgText>
            </GrowIn>
          );
        })}
      </Svg>

      {/* Touches for the whole wheel */}
      <GestureDetector gesture={gesture}>
        <View style={{ position: 'absolute', top: 0, left: 0, width, height }} accessible={false} />
      </GestureDetector>

      {/* Back and the one line of text */}
      <View pointerEvents="box-none" style={{ position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 20, paddingTop: insets.top + 12 }}>
        <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Back" hitSlop={12} style={{ paddingTop: 4 }}>
          <Feather name="arrow-left" size={22} color={INK} />
        </Pressable>
        <Text accessibilityRole="header" style={{ flex: 1, fontFamily: headingFont, fontSize: 26, lineHeight: 32, fontWeight: '500', color: INK }}>Name what you&apos;re feeling</Text>
      </View>

      {canSave && <DonePill picks={picks} onPress={save} bottom={Math.max(28, insets.bottom + 8)} />}
    </GestureHandlerRootView>
  );
}

// The dark pill at the bottom right: a dot in each picked feeling's colour, then a check.
function DonePill({ picks, onPress, bottom }: { picks: EmotionPick[]; onPress: () => void; bottom: number }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Save ${picks.length} ${picks.length === 1 ? 'feeling' : 'feelings'}`}
      style={{ position: 'absolute', right: 20, bottom }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: DONE_PILL, borderRadius: 999, paddingVertical: 12, paddingHorizontal: 16 }}>
        {picks.map(p => (
          <View key={`${p.midId}-${p.wordId}`} style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: EMOTION_CORES.find(c => c.id === p.coreId)?.color }} />
        ))}
        <Feather name="check" size={18} color="#FFFFFF" style={{ marginLeft: picks.length > 0 ? 4 : 0 }} />
      </View>
    </Pressable>
  );
}
