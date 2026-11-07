import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable, ScrollView, AccessibilityInfo, Alert, useWindowDimensions } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { G, Path, Circle, Text as SvgText } from 'react-native-svg';
import Animated, {
  Easing, cancelAnimation, runOnJS, useAnimatedReaction, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming,
} from 'react-native-reanimated';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import * as Haptics from 'expo-haptics';
import { Feather } from '@expo/vector-icons';
import { useFonts } from 'expo-font';
import { Fraunces_500Medium } from '@expo-google-fonts/fraunces';
import {
  EMOTION_CORES, INK, WHEEL_BACKGROUND, meaningFor, pickDescription, tagNameFor, tint, type EmotionPick,
} from '@/lib/emotions';
import { addTagsToEntry, getEntryEmotionNames, removeTagsFromEntry } from '@/lib/offline-entries';
import { setLoggedEmotions } from '@/lib/last-saved-entry';

// Name your emotions: a half wheel on the left edge of the screen. Spin the
// core ring, open a feeling, pick up to three words. Measurements are for a
// 390-wide screen and scale with the width.

const BASE_WIDTH = 390;
const CENTER_Y_SHARE = 496 / 844;
const RADII = { hub: 40, coreIn: 46, coreOut: 120, midIn: 124, midOut: 218, specIn: 222, specOut: 382 };
// First open: the core ring is drawn large (easier to spin and tap) with two
// slimmer, empty "ghost" rings beyond it hinting there is more. Once a feeling
// is chosen it settles to the RADII above.
const BIG = { hub: 56, coreIn: 66, coreOut: 222, ghost1In: 228, ghost1Out: 292, ghost2In: 298, ghost2Out: 336 };
// One feeling is added at a time; an entry can hold three in all.
const MAX_FEELINGS = 3;
// The three words of the chosen feeling are spread over this many degrees, centred on the middle line.
const WORD_ARC = 90;
// How far the ring turns for a given swipe, relative to the finger's own distance along the ring.
const TURN_RATE = 1.5;
const DONE_PILL = '#2B2440';
const HUB_BORDER = '#CFC7BA';
const CORE_COUNT = EMOTION_CORES.length;
const CORE_STEP = 360 / CORE_COUNT;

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

// A whole ring of segments that fades and grows out from the centre of the wheel when it appears.
// With `spin`, the ring is drawn on a turning disc (as the first ring is) so it can be rotated to a new position.
function GrowGroup({ delay, cx, cy, width, height, instant, spin, children }: { delay: number; cx: number; cy: number; width: number; height: number; instant: boolean; spin?: { r: number; style: object }; children: React.ReactNode }) {
  const progress = useSharedValue(instant ? 1 : 0);
  useEffect(() => {
    if (!instant) progress.set(withDelay(delay, withTiming(1, { duration: 260, easing: Easing.out(Easing.cubic) })));
  }, [delay, instant, progress]);
  const style = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ scale: 0.88 + 0.12 * progress.value }],
    transformOrigin: [cx, cy, 0],
  }));
  return (
    <Animated.View pointerEvents="none" style={[{ position: 'absolute', top: 0, left: 0, width, height }, style]}>
      {spin ? (
        <Animated.View style={[{ position: 'absolute', left: cx - spin.r - 2, top: cy - spin.r - 2, width: 2 * spin.r + 4, height: 2 * spin.r + 4 }, spin.style]}>
          <Svg width={2 * spin.r + 4} height={2 * spin.r + 4} viewBox={`${cx - spin.r - 2} ${cy - spin.r - 2} ${2 * spin.r + 4} ${2 * spin.r + 4}`}>{children}</Svg>
        </Animated.View>
      ) : (
        <Svg width={width} height={height}>{children}</Svg>
      )}
    </Animated.View>
  );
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
  // True while the second ring turns to bring the tapped feeling to the middle.
  const [midTurning, setMidTurning] = useState(false);
  const midRotation = useSharedValue(0);
  const [picks, setPicks] = useState<EmotionPick[]>([]);
  const [initialNames, setInitialNames] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [screenReader, setScreenReader] = useState(false);
  const rotation = useSharedValue(0);
  // true until a feeling is chosen; `introP` eases 1 -> 0 as the ring settles
  const [intro, setIntro] = useState(true);
  const introP = useSharedValue(1);
  const introSV = useSharedValue(true);
  const justLeftIntro = useRef(false);

  // The large ring must clear the heading and the bottom edge on short phones.
  const bigS = Math.min(s, Math.max(0.5, Math.min(cy - 150, height - cy - 24) / BIG.ghost2Out));
  const RB = useMemo(() => ({
    hub: BIG.hub * bigS, coreIn: BIG.coreIn * bigS, coreOut: BIG.coreOut * bigS,
    ghost1In: BIG.ghost1In * bigS, ghost1Out: BIG.ghost1Out * bigS, ghost2In: BIG.ghost2In * bigS, ghost2Out: BIG.ghost2Out * bigS,
  }), [bigS]);

  // Latest values for the tap handler, which runs from a gesture callback.
  const live = useRef({ selectedCore, selectedMid, spinning, midTurning, picks, intro, logged: initialNames });
  live.current = { selectedCore, selectedMid, spinning, midTurning, picks, intro, logged: initialNames };

  // A new first-ring feeling (or the opening view) brings the second ring back to its first position.
  useEffect(() => {
    cancelAnimation(midRotation);
    midRotation.set(0);
    setMidTurning(false);
  }, [selectedCore, midRotation]);

  useEffect(() => {
    AccessibilityInfo.isScreenReaderEnabled().then(setScreenReader);
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setScreenReader);
    return () => sub.remove();
  }, []);

  // Feelings already on the entry stay as they are; this wheel adds one more. An entry holds three at most.
  useEffect(() => {
    if (!entryId) return;
    let alive = true;
    getEntryEmotionNames(entryId).then(names => {
      if (!alive || !names) return;
      setInitialNames(names);
      if (names.length >= MAX_FEELINGS) {
        Alert.alert('Three feelings are already named', 'Remove one on the entry if you want to add a different one.', [{ text: 'OK', onPress: () => router.back() }]);
      }
    });
    return () => { alive = false; };
  }, [entryId]);

  function leaveIntro() {
    if (!live.current.intro) return;
    justLeftIntro.current = true;
    setTimeout(() => { justLeftIntro.current = false; }, 900);
    setIntro(false);
    introSV.set(false);
    if (reduceMotion) introP.set(0);
    else introP.set(withTiming(0, { duration: 480, easing: Easing.out(Easing.cubic) }));
  }

  // Back to the opening view: the large first ring alone, with nothing chosen.
  function returnToIntro() {
    if (live.current.intro) return;
    setSpinning(false);
    setSelectedCore(null);
    setSelectedMid(null);
    setPicks([]);
    setIntro(true);
    introSV.set(true);
    Haptics.selectionAsync().catch(() => {});
    if (reduceMotion) introP.set(1);
    else introP.set(withTiming(1, { duration: 420, easing: Easing.out(Easing.cubic) }));
  }

  // ----- spinning -----
  const tick = useCallback(() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {}); }, []);

  const finishSpin = useCallback((index: number) => {
    setSpinning(false);
    // While the large ring is showing, spinning only spins: a feeling is chosen by tapping it.
    if (live.current.intro) return;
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
    leaveIntro();
    setSelectedCore(previous => {
      if (previous !== index) setSelectedMid(null);
      return index;
    });
    cancelAnimation(rotation);
    if (reduceMotion) rotation.set(target);
    else rotation.set(withTiming(target, { duration: 550, easing: Easing.bezier(0.2, 0.8, 0.2, 1) }));
  }

  // Turns the second ring the short way round so the chosen feeling sits level with the centre of the wheel.
  // The ring repeats every half turn, so the pieces leaving the top come back in at the bottom.
  function turnMidTo(index: number, count: number) {
    const span = 180 / count;
    const target = 90 - (index + 0.5) * span;
    const current = midRotation.get();
    const next = current + (mod(target - current + 90, 180) - 90);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    cancelAnimation(midRotation);
    if (reduceMotion) { midRotation.set(next); setMidTurning(false); return; }
    setMidTurning(true);
    midRotation.set(withTiming(next, { duration: 450, easing: Easing.bezier(0.2, 0.8, 0.2, 1) }, finished => {
      if (finished) runOnJS(setMidTurning)(false);
    }));
    setTimeout(() => setMidTurning(false), 800);
  }

  // ----- taps -----
  function handleTap(x: number, y: number) {
    const { selectedCore: core, selectedMid: mid, spinning, midTurning: turning, picks: current, intro: first } = live.current;
    const busy = spinning || turning;
    const dx = x - cx;
    const dy = y - cy;
    const r = Math.hypot(dx, dy);
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;

    if (first) {
      if (r >= RB.coreIn && r <= RB.coreOut) {
        spinTo(Math.floor(mod(angle - rotation.get() + CORE_STEP / 2, 360) / CORE_STEP));
      }
      return;
    }
    if (r >= R.coreIn && r <= R.coreOut) {
      // Tapping the first ring while the others are open closes them and shows the first ring on its own.
      returnToIntro();
      return;
    }
    if (busy || core === null || angle < -90 || angle > 90) return;
    const mids = EMOTION_CORES[core].mids;

    if (r >= R.midIn && r <= R.midOut) {
      // Where the tap lands on the turning ring, which repeats every half turn.
      const index = Math.min(mids.length - 1, Math.floor(mod(angle - midRotation.get() + 90, 180) / (180 / mids.length)));
      if (index === mid) return; // already in the middle
      setSelectedMid(index);
      turnMidTo(index, mids.length);
      return;
    }
    if (mid !== null && r >= R.specIn && r <= R.specOut) {
      // The three words are spread over a wider arc, centred on the middle line.
      if (angle < -WORD_ARC / 2 || angle > WORD_ARC / 2) return;
      const slot = Math.min(2, Math.floor((angle + WORD_ARC / 2) / (WORD_ARC / 3)));
      const word = mids[mid].words[slot];
      const pick: EmotionPick = { coreId: EMOTION_CORES[core].id, midId: mids[mid].id, wordId: word.id };
      const has = current.some(p => p.wordId === pick.wordId && p.midId === pick.midId && p.coreId === pick.coreId);
      if (has) { setPicks([]); return; }
      if (live.current.logged.includes(tagNameFor(pick))) { Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {}); return; }
      Haptics.selectionAsync().catch(() => {});
      setPicks([pick]); // choosing another word swaps the choice: one feeling at a time
    }
  }

  // ----- gestures -----
  const startRotation = useSharedValue(0);
  const startRadius = useSharedValue(0);
  const dragging = useSharedValue(false);
  // Whichever ring is active is the one a swipe turns: the first ring on the opening view, the second ring once it is open.
  const ringTwoActive = useSharedValue(false);
  const midSpan = useSharedValue(45);
  const dragsMid = useSharedValue(false);
  useEffect(() => {
    ringTwoActive.set(!intro && selectedCore !== null);
    midSpan.set(selectedCore !== null ? 180 / EMOTION_CORES[selectedCore].mids.length : 45);
  }, [intro, selectedCore, ringTwoActive, midSpan]);
  const instant = reduceMotion;
  // How far a swipe turns the wheel: the distance for a quarter of a segment
  // scales with the ring's middle radius, so the large ring turns more slowly.
  const normalMidR = ((R.coreIn + R.coreOut) / 2);
  const ringTwoMidR = (R.midIn + R.midOut) / 2;
  const coreOutPx = R.coreOut;

  // Scrolling the second ring: the words are put away while it moves, then it settles with a feeling in the middle.
  const beginMidScroll = useCallback(() => { setMidTurning(true); setSelectedMid(null); }, []);
  const endMidScroll = useCallback(() => { setMidTurning(false); }, []);
  const bigMidR = ((RB.coreIn + RB.coreOut) / 2);

  const handleTapRef = useRef(handleTap);
  handleTapRef.current = handleTap;
  const callTap = useCallback((x: number, y: number) => handleTapRef.current(x, y), []);

  const gesture = useMemo(() => {
  const pan = Gesture.Pan()
    .minDistance(8)
    .activeOffsetY([-8, 8])
    .failOffsetX([-30, 30])
    .onBegin(event => {
      dragsMid.set(false);
      if (!introSV.get() && ringTwoActive.get()) {
        // Second ring open: a swipe on the first ring does nothing; anywhere else turns the second ring.
        if (Math.hypot(event.x - cx, event.y - cy) <= coreOutPx) { dragging.set(false); return; }
        dragsMid.set(true);
        startRadius.set(ringTwoMidR);
        dragging.set(true);
        return;
      }
      cancelAnimation(rotation);
      startRotation.set(rotation.get());
      startRadius.set(introSV.get() ? bigMidR : normalMidR);
      dragging.set(true);
    })
    .onStart(() => {
      if (!dragging.get()) return;
      if (dragsMid.get()) {
        cancelAnimation(midRotation);
        startRotation.set(midRotation.get());
        runOnJS(beginMidScroll)();
        return;
      }
      // Nothing is hidden while the first ring is up, so skip the re-render that would rebuild the gesture mid-swipe.
      if (!introSV.get()) runOnJS(setSpinning)(true);
    })
    .onUpdate(event => {
      if (!dragging.get()) return;
      const turn = (event.translationY / startRadius.get()) * (180 / Math.PI) * TURN_RATE;
      if (dragsMid.get()) midRotation.set(startRotation.get() + turn);
      else rotation.set(startRotation.get() + turn);
    })
    .onFinalize((_event, success) => {
      // A swipe that was cancelled before it ended must not leave the second ring marked as moving.
      if (!success && dragsMid.get()) runOnJS(endMidScroll)();
    })
    .onEnd(event => {
      if (!dragging.get()) return;
      dragging.set(false);
      if (dragsMid.get()) {
        // Settle with a feeling level with the middle of the wheel.
        const step = midSpan.get();
        const base = 90 - step / 2;
        const projected = midRotation.get() + (event.velocityY / startRadius.get()) * (180 / Math.PI) * 0.12;
        const target = base + Math.round((projected - base) / step) * step;
        if (instant) {
          midRotation.set(target);
          runOnJS(endMidScroll)();
        } else {
          midRotation.set(withTiming(target, { duration: 450, easing: Easing.bezier(0.2, 0.8, 0.2, 1) }, finished => {
            if (finished) runOnJS(endMidScroll)();
          }));
        }
        return;
      }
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
      if (success) runOnJS(callTap)(event.x, event.y);
    });

  return Gesture.Race(pan, tap);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instant, bigMidR, normalMidR, ringTwoMidR, coreOutPx, finishSpin, callTap, beginMidScroll, endMidScroll, cy]);

  // The turning rings are plain views moved by animated styles, which update on every frame of the swipe.
  const origin: [number, number, number] = [cx, cy, 0];
  // The turning surface is a square centred on the wheel's centre, so the half of the ring that is
  // off the left edge of the screen exists too and swings into view as the ring turns.
  const rotateStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${rotation.value}deg` }] }));
  const midRotateStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${midRotation.value}deg` }] }));
  const spinBox = (r: number) => ({ position: 'absolute', left: cx - r - 2, top: cy - r - 2, width: 2 * r + 4, height: 2 * r + 4 }) as const;
  const spinView = (r: number) => `${cx - r - 2} ${cy - r - 2} ${2 * r + 4} ${2 * r + 4}`;
  // Large ring settles into the normal one: it shrinks and fades as the normal ring grows in.
  const settle = R.coreOut / RB.coreOut;
  const bigLayerStyle = useAnimatedStyle(() => ({ opacity: Math.min(1, introP.value * 1.6), transform: [{ scale: settle + (1 - settle) * introP.value }], transformOrigin: origin }));
  const normalLayerStyle = useAnimatedStyle(() => ({ opacity: 1 - introP.value, transform: [{ scale: 1 + (1 / settle - 1) * introP.value }], transformOrigin: origin }));
  const ghostStyle = useAnimatedStyle(() => ({ opacity: introP.value }));
  const fill = { position: 'absolute', top: 0, left: 0, width, height } as const;

  // ----- geometry, built once per screen size -----
  const corePaths = useMemo(() => EMOTION_CORES.map((_, i) => ({
    d: sectorPath(cx, cy, R.coreIn, R.coreOut, i * CORE_STEP - CORE_STEP / 2, i * CORE_STEP + CORE_STEP / 2),
    label: point(cx, cy, (R.coreIn + R.coreOut) / 2, i * CORE_STEP),
  })), [cy, R]);

  const corePathsBig = useMemo(() => EMOTION_CORES.map((_, i) => ({
    d: sectorPath(cx, cy, RB.coreIn, RB.coreOut, i * CORE_STEP - CORE_STEP / 2, i * CORE_STEP + CORE_STEP / 2),
    label: point(cx, cy, (RB.coreIn + RB.coreOut) / 2, i * CORE_STEP),
  })), [cy, RB]);
  const ghost1 = useMemo(() => sectorPath(cx, cy, RB.ghost1In, RB.ghost1Out, -90, 90), [cy, RB]);
  const ghost2 = useMemo(() => sectorPath(cx, cy, RB.ghost2In, RB.ghost2Out, -90, 90), [cy, RB]);

  const core = selectedCore !== null ? EMOTION_CORES[selectedCore] : null;
  const midPaths = useMemo(() => {
    if (selectedCore === null) return [];
    const mids = EMOTION_CORES[selectedCore].mids;
    const span = 180 / mids.length;
    // The ring is drawn twice round (180 degrees apart) so turning it never leaves a gap.
    return [...mids, ...mids].map((m, idx) => {
      const from = -90 + idx * span;
      return { d: sectorPath(cx, cy, R.midIn, R.midOut, from, from + span), label: point(cx, cy, (R.midIn + R.midOut) / 2, from + span / 2), angle: from + span / 2, j: idx % mids.length };
    });
  }, [selectedCore, cy, R]);

  const specificPaths = useMemo(() => {
    if (selectedCore === null || selectedMid === null) return [];
    const start = -WORD_ARC / 2;
    return [0, 1, 2].map(k => {
      const from = start + (k * WORD_ARC) / 3;
      const to = from + WORD_ARC / 3;
      return { d: sectorPath(cx, cy, R.specIn, R.specOut, from, to), label: point(cx, cy, (R.specIn + R.specOut) / 2, (from + to) / 2), angle: (from + to) / 2 };
    });
  }, [selectedCore, selectedMid, cy, R]);

  const isPicked = (coreId: string, midId: string, wordId: string) =>
    picks.some(p => p.coreId === coreId && p.midId === midId && p.wordId === wordId);

  // ----- saving -----
  const pickNames = picks.map(tagNameFor);
  const canSave = picks.length === 1 && initialNames.length < MAX_FEELINGS;
  const exitP = useSharedValue(0);
  const [exiting, setExiting] = useState(false);
  const left = useRef(false);
  const leave = useCallback(() => {
    if (left.current) return;
    left.current = true;
    router.back();
  }, []);

  async function save() {
    if (saving || exiting || !canSave) return;
    if (!entryId) { router.back(); return; }
    setSaving(true);
    const addedOk = await addTagsToEntry(entryId, picks.map(p => ({ name: tagNameFor(p), category: 'emotion', core: p.coreId, mid: p.midId })));
    setSaving(false);
    if (!addedOk) {
      Alert.alert("Couldn't save your feeling", 'Check your connection and try again.');
      return;
    }
    setLoggedEmotions(entryId, [...initialNames, ...pickNames]);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    if (reduceMotion) { leave(); return; }
    // The wheel folds away and the feeling lifts off as a chip, then the screen closes.
    setExiting(true);
    exitP.set(withTiming(1, { duration: 560, easing: Easing.inOut(Easing.cubic) }, finished => {
      if (finished) runOnJS(leave)();
    }));
    setTimeout(leave, 1200);
  }

  const exitStyle = useAnimatedStyle(() => ({
    opacity: 1 - exitP.value,
    transform: [{ scale: 1 - 0.3 * exitP.value }],
    transformOrigin: origin,
  }));
  const chipStyle = useAnimatedStyle(() => ({
    opacity: exitP.value < 0.2 ? exitP.value * 5 : exitP.value > 0.8 ? (1 - exitP.value) * 5 : 1,
    transform: [{ translateY: -exitP.value * height * 0.16 }, { scale: 0.85 + 0.25 * exitP.value }],
  }));

  const headingFont = fontsLoaded ? 'Fraunces_500Medium' : undefined;

  // ----- screen reader version: a plain list, since a spinning wheel can't be used with one -----
  if (screenReader) {
    return (
      <View style={{ flex: 1, backgroundColor: WHEEL_BACKGROUND }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingTop: insets.top + 12, paddingBottom: 12 }}>
          <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Back" hitSlop={10}>
            <Feather name="arrow-left" size={22} color={INK} />
          </Pressable>
          <Text accessibilityRole="header" style={{ flex: 1, fontFamily: headingFont, fontSize: 26, lineHeight: 32, fontWeight: '500', color: INK }}>Notice what's here</Text>
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 120 }}>
          {EMOTION_CORES.map(c => c.mids.map(m => m.words.map(w => {
            const pick: EmotionPick = { coreId: c.id, midId: m.id, wordId: w.id };
            const on = isPicked(c.id, m.id, w.id);
            const full = !on && initialNames.includes(tagNameFor(pick));
            return (
              <Pressable
                key={`${c.id}-${m.id}-${w.id}`}
                accessibilityRole="button"
                accessibilityLabel={pickDescription(pick)}
                accessibilityState={{ selected: on, disabled: full }}
                onPress={() => setPicks(on ? [] : [pick])}
                style={{ minHeight: 44, justifyContent: 'center', paddingVertical: 6 }}>
                <Text style={{ fontSize: 16, color: INK, fontWeight: on ? '700' : '400' }}>{pickDescription(pick)}</Text>
              </Pressable>
            );
          })))}
        </ScrollView>
        {canSave && <SelectionBar pick={picks[0]} onPress={save} bottom={Math.max(20, insets.bottom + 8)} />}
      </View>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: WHEEL_BACKGROUND }}>
      <Animated.View pointerEvents={exiting ? 'none' : 'box-none'} style={[fill, exitStyle]}>
      {/* First open only: two empty rings beyond the large core ring */}
      {(intro || justLeftIntro.current) && (
        <Animated.View pointerEvents="none" style={[fill, ghostStyle]}>
          <Svg width={width} height={height}>
            <Path d={ghost2} fill="#F4EFE6" stroke="#E9E1D4" strokeWidth={1.5} />
            <Path d={ghost1} fill="#F1EBE1" stroke="#E6DDCF" strokeWidth={1.5} />
          </Svg>
        </Animated.View>
      )}

      {/* The large core ring (first open); it spins, and fades as it settles */}
      <Animated.View pointerEvents="none" style={[fill, bigLayerStyle]}>
        <Animated.View style={[spinBox(RB.coreOut), rotateStyle]}>
          <Svg width={2 * RB.coreOut + 4} height={2 * RB.coreOut + 4} viewBox={spinView(RB.coreOut)}>
            {corePathsBig.map((c, i) => {
              const coreDef = EMOTION_CORES[i];
              const on = selectedCore === i;
              return (
                <G key={coreDef.id}>
                  <Path d={c.d} fill={on ? coreDef.color : tint(coreDef.color, 0.2)} stroke={on ? INK : WHEEL_BACKGROUND} strokeWidth={on ? 2.5 : 2} />
                  <SvgText x={c.label[0]} y={c.label[1] + 6} fontSize={17 * bigS / s} fontWeight="600" fill={INK} textAnchor="middle" transform={`rotate(${i * CORE_STEP} ${c.label[0]} ${c.label[1]})`}>
                    {coreDef.label}
                  </SvgText>
                </G>
              );
            })}
          </Svg>
        </Animated.View>
        <Svg width={width} height={height} style={fill}>
          <Circle cx={cx} cy={cy} r={RB.hub} fill="#FFFFFF" stroke={HUB_BORDER} strokeWidth={1.5} />
          <Circle cx={cx} cy={cy} r={5.6 * bigS} fill={INK} />
        </Svg>
      </Animated.View>

      {/* The normal core ring (once a feeling is chosen); it spins */}
      <Animated.View pointerEvents="none" style={[fill, normalLayerStyle]}>
        <Animated.View style={[spinBox(R.coreOut), rotateStyle]}>
          <Svg width={2 * R.coreOut + 4} height={2 * R.coreOut + 4} viewBox={spinView(R.coreOut)}>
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
          </Svg>
        </Animated.View>
        <Svg width={width} height={height} style={fill}>
          <Circle cx={cx} cy={cy} r={R.hub} fill="#FFFFFF" stroke={HUB_BORDER} strokeWidth={1.5} />
          <Circle cx={cx} cy={cy} r={4 * s} fill={INK} />
        </Svg>
      </Animated.View>

      {/* Kinds of the chosen feeling */}
      {core && !spinning && (
        <GrowGroup key={core.id} delay={justLeftIntro.current ? 200 : 0} cx={cx} cy={cy} width={width} height={height} instant={instant} spin={{ r: R.midOut, style: midRotateStyle }}>
          {midPaths
            .map((m, idx) => ({ ...m, idx }))
            .sort((a, b) => Number(a.j === selectedMid) - Number(b.j === selectedMid))
            .map(({ d, label, angle, j, idx }) => {
              const on = selectedMid === j;
              const mid = core.mids[j];
              return (
                <G key={`${core.id}-${mid.id}-${idx}`}>
                  <Path d={d} fill={on ? core.color : tint(core.color, 0.55)} stroke={on ? INK : WHEEL_BACKGROUND} strokeWidth={on ? 2.5 : 2} />
                  <SvgText x={label[0]} y={label[1] + 4} fontSize={12} fontWeight="500" fill={INK} textAnchor="middle" transform={`rotate(${angle} ${label[0]} ${label[1]})`}>
                    {mid.label}
                  </SvgText>
                </G>
              );
            })}
        </GrowGroup>
      )}

      {/* Words for the chosen kind */}
      {core && selectedMid !== null && !spinning && !midTurning && (
        <GrowGroup key={`${core.id}-${core.mids[selectedMid].id}`} delay={0} cx={cx} cy={cy} width={width} height={height} instant={instant}>
          {specificPaths
            .map((path, k) => ({ ...path, k }))
            .sort((a, b) => Number(isPicked(core.id, core.mids[selectedMid].id, core.mids[selectedMid].words[a.k].id)) - Number(isPicked(core.id, core.mids[selectedMid].id, core.mids[selectedMid].words[b.k].id)))
            .map(({ d, label, angle, k }) => {
              const mid = core.mids[selectedMid];
              const word = mid.words[k];
              const on = isPicked(core.id, mid.id, word.id);
              const dimmed = !on && initialNames.includes(tagNameFor({ coreId: core.id, midId: mid.id, wordId: word.id }));
              return (
                <G key={`${core.id}-${mid.id}-${word.id}`}>
                  <Path d={d} fill={on ? core.color : tint(core.color, 0.75)} stroke={on ? INK : WHEEL_BACKGROUND} strokeWidth={on ? 2.5 : 2} opacity={dimmed ? 0.5 : 1} />
                  <SvgText x={label[0]} y={label[1] + 4.5} fontSize={13} fontWeight="500" fill={INK} textAnchor="middle" opacity={dimmed ? 0.5 : 1} transform={`rotate(${angle} ${label[0]} ${label[1]})`}>
                    {word.label}
                  </SvgText>
                </G>
              );
            })}
        </GrowGroup>
      )}

      {/* A quiet nudge that the wheel turns: two small chevrons, first open only */}
      {intro && (
        <View pointerEvents="none" style={{ position: 'absolute', right: 14, top: cy - 50, height: 100, justifyContent: 'space-between', alignItems: 'center', opacity: 0.55 }}>
          <Feather name="chevron-up" size={22} color="#8a7a6f" />
          <Feather name="chevron-down" size={22} color="#8a7a6f" />
        </View>
      )}

      {/* Touches for the whole wheel */}
      <GestureDetector gesture={gesture}>
        <View style={{ position: 'absolute', top: 0, left: 0, width, height }} accessible={false} />
      </GestureDetector>

      {/* Back and the one line of text */}
      <View pointerEvents="box-none" style={{ position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 20, paddingTop: insets.top + 12 }}>
        <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Back" hitSlop={12} style={{ paddingTop: 4 }}>
          <Feather name="arrow-left" size={22} color={INK} />
        </Pressable>
        <Text accessibilityRole="header" style={{ flex: 1, fontFamily: headingFont, fontSize: 26, lineHeight: 32, fontWeight: '500', color: INK }}>Notice what's here</Text>
      </View>

      {canSave && <SelectionBar pick={picks[0]} onPress={save} bottom={Math.max(20, insets.bottom + 8)} />}
      </Animated.View>

      {/* On save: the chosen feeling lifts off as a chip while the wheel folds away */}
      {exiting && picks[0] && (
        <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: 0, right: 0, top: cy - 20, alignItems: 'center' }, chipStyle]}>
          <View style={{ backgroundColor: EMOTION_CORES.find(c => c.id === picks[0].coreId)?.color, borderRadius: 999, paddingVertical: 10, paddingHorizontal: 20 }}>
            <Text style={{ fontSize: 17, fontWeight: '600', color: INK }}>{tagNameFor(picks[0])}</Text>
          </View>
        </Animated.View>
      )}
    </GestureHandlerRootView>
  );
}

// One bar along the bottom once a word is chosen: the word, its short meaning, and a tick that saves it.
function SelectionBar({ pick, onPress, bottom }: { pick: EmotionPick; onPress: () => void; bottom: number }) {
  const name = tagNameFor(pick);
  const meaning = meaningFor(pick);
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{ position: 'absolute', left: 12, right: 12, bottom, flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#FFFFFF', borderWidth: 0.5, borderColor: '#E6DDCF', borderRadius: 18, paddingVertical: 10, paddingLeft: 16, paddingRight: 10 }}>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 15, fontWeight: '700', color: INK }}>{name}</Text>
        {meaning !== '' && <Text style={{ fontSize: 13, lineHeight: 18, color: '#57534e', marginTop: 1 }}>{meaning}</Text>}
      </View>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`Save ${name}`} hitSlop={6}>
        <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: DONE_PILL, alignItems: 'center', justifyContent: 'center' }}>
          <Feather name="check" size={22} color="#FFFFFF" />
        </View>
      </Pressable>
    </View>
  );
}
