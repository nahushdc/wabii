import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Keyboard, Pressable, ScrollView, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  interpolate, interpolateColor, runOnJS, useAnimatedKeyboard, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming,
} from 'react-native-reanimated';
import { Feather, Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { BoldText } from '@/components/bold-text';
import { askAboutDigest, type AskTurn } from '@/lib/digest-ask';
import { trackReflectionQuestion } from '@/lib/analytics';

// The same orange as the active tab. Solid, so it stands out against every band colour.
const ORANGE = '#E85D2C';
const ICON_SIZE = 46;
const EDGE = 14;
// How far the page has to scroll before an empty box tucks itself away.
const COLLAPSE_SCROLL = 120;

type Notice = 'offline' | 'limit' | 'error';

const NOTICE_COPY: Record<Notice, { title: string; body: string }> = {
  offline: { title: 'Not connected to the internet', body: 'Your question is still in the box.' },
  limit: { title: "Let's pause here", body: 'Close this to start a fresh conversation.' },
  error: { title: "Couldn't get an answer", body: 'Your question is still in the box.' },
};

export type DigestAskHandle = {
  // The "Ask about this" button: opens the box with a passage attached.
  openWithQuote: (passage: string) => void;
  // The page's scroll position, so an empty box can tuck itself away.
  onScroll: (y: number) => void;
  // Whether a finger is dragging the page right now (see onBlur below).
  onDragState: (dragging: boolean) => void;
};

// A small orange button in the corner that turns into a text box for asking
// about the reflection. Three states: just the button; open and empty (tucks
// away again on a tap outside or a long scroll); holding a draft, a quote or
// an answer (never closes by itself, only the X closes it).
export const DigestAsk = forwardRef<DigestAskHandle, { digestId: string; reflectionType?: 'monthly' }>(
  function DigestAsk({ digestId, reflectionType = 'monthly' }, ref) {
    const insets = useSafeAreaInsets();
    const { width, height } = useWindowDimensions();
    const reduceMotion = useReducedMotion();
    const keyboard = useAnimatedKeyboard();
    const barWidth = width - EDGE * 2;

    const [open, setOpen] = useState(false);
    const [shown, setShown] = useState(false); // the box's contents stay mounted while it closes
    const [text, setText] = useState('');
    const [quote, setQuote] = useState<string | null>(null);
    const [turns, setTurns] = useState<AskTurn[]>([]);
    const [current, setCurrent] = useState<{ question: string; quote: string | null } | null>(null);
    const [sending, setSending] = useState(false);
    const [notice, setNotice] = useState<Notice | null>(null);

    const progress = useSharedValue(0);
    const inputRef = useRef<TextInput>(null);
    const scrollY = useRef(0);
    const openedAtY = useRef(0);
    const openedAt = useRef(0);
    const dragging = useRef(false);
    const busy = useRef(false);        // set the moment a question is sent, before state catches up
    const requestId = useRef(0);       // an answer to a cleared conversation is ignored
    const latest = useRef({ open, text, quote, turns, notice, current });
    latest.current = { open, text, quote, turns, notice, current };

    const canCollapse = useCallback(() => {
      const s = latest.current;
      return !busy.current && !s.text.trim() && !s.quote && s.turns.length === 0 && !s.current && !s.notice;
    }, []);

    const openBox = useCallback(() => {
      if (latest.current.open) return;
      setOpen(true);
      setShown(true);
      openedAtY.current = scrollY.current;
      openedAt.current = Date.now();
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      progress.value = reduceMotion ? withTiming(1, { duration: 1 }) : withSpring(1, { damping: 14, stiffness: 190, mass: 0.8 });
    }, [progress, reduceMotion]);

    const closeBox = useCallback(() => {
      setOpen(false);
      Keyboard.dismiss();
      progress.value = withTiming(0, { duration: reduceMotion ? 1 : 220 }, (finished) => {
        if (finished) runOnJS(setShown)(false);
      });
    }, [progress, reduceMotion]);

    const clearAll = useCallback(() => {
      requestId.current += 1;
      busy.current = false;
      setText('');
      setQuote(null);
      setTurns([]);
      setCurrent(null);
      setNotice(null);
      setSending(false);
      // Let the state above land before asking whether the box may close.
      closeBox();
    }, [closeBox]);

    useImperativeHandle(ref, () => ({
      openWithQuote: (passage: string) => {
        setQuote(passage.trim().slice(0, 1500));
        openBox();
      },
      onScroll: (y: number) => {
        scrollY.current = y;
        if (latest.current.open && canCollapse() && Math.abs(y - openedAtY.current) > COLLAPSE_SCROLL) closeBox();
      },
      onDragState: (d: boolean) => { dragging.current = d; },
    }), [openBox, closeBox, canCollapse]);

    // Android's back button closes an empty box, or lowers the keyboard,
    // before it would leave the page.
    useEffect(() => {
      if (!open) return;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (Keyboard.isVisible()) { Keyboard.dismiss(); return true; }
        if (canCollapse()) { closeBox(); return true; }
        return false;
      });
      return () => sub.remove();
    }, [open, canCollapse, closeBox]);

    async function send(overrideQuestion?: string, overrideQuote?: string | null) {
      const question = (overrideQuestion ?? text).trim();
      if (!question || busy.current) return;
      const passage = overrideQuote !== undefined ? overrideQuote : quote;
      const id = ++requestId.current;
      busy.current = true;
      setCurrent({ question, quote: passage });
      setText('');
      setQuote(null);
      setNotice(null);
      setSending(true);
      Keyboard.dismiss(); // the answer needs the room
      trackReflectionQuestion({ type: reflectionType, hasQuote: !!passage, turn: Math.floor(turns.length / 2) + 1 });

      const result = await askAboutDigest({ digestId, question, quote: passage, history: turns });
      if (id !== requestId.current) return; // cleared while waiting
      busy.current = false;
      setSending(false);
      if (result.ok) {
        setTurns(prev => [...prev, { role: 'user', content: question }, { role: 'assistant', content: result.reply }]);
      } else {
        setNotice(result.kind);
        setText(question);
        setQuote(passage);
      }
    }

    const dockStyle = useAnimatedStyle(() => ({
      transform: [{ translateY: -Math.max(0, keyboard.height.value - insets.bottom) }],
    }));

    const barStyle = useAnimatedStyle(() => ({
      width: interpolate(progress.value, [0, 1], [ICON_SIZE, barWidth]),
      backgroundColor: interpolateColor(progress.value, [0, 0.5], [ORANGE, '#FFFFFF']),
      borderColor: interpolateColor(progress.value, [0, 0.5], ['rgba(232, 93, 44, 0)', '#D9C8B6']),
    }));
    const iconStyle = useAnimatedStyle(() => ({
      opacity: interpolate(progress.value, [0, 0.4], [1, 0], 'clamp'),
      transform: [{ scale: interpolate(progress.value, [0, 0.4], [1, 0.6], 'clamp') }],
    }));
    const contentStyle = useAnimatedStyle(() => ({
      opacity: interpolate(progress.value, [0.35, 1], [0, 1], 'clamp'),
    }));

    const hasDraft = !!text.trim() || !!quote;
    const showCard = sending || !!notice || turns.length > 0;
    const answer = turns.length ? turns[turns.length - 1].content : null;
    // A failed question is shown with its error; otherwise the latest exchange.
    const cardQuestion = current?.question ?? null;
    const cardQuote = current?.quote ?? null;

    return (
      <View pointerEvents="box-none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}>
        <Animated.View
          pointerEvents="box-none"
          style={[{ position: 'absolute', left: EDGE, right: EDGE, bottom: insets.bottom + EDGE, alignItems: 'flex-end' }, dockStyle]}>

          {showCard && (
            <View style={{
              width: '100%', backgroundColor: '#ffffff', borderRadius: 20, borderWidth: 1, borderColor: '#E8E0D7',
              paddingHorizontal: 16, paddingTop: 14, paddingBottom: 12, marginBottom: 8,
              shadowColor: '#1c1917', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.08, shadowRadius: 10, elevation: 4,
            }}>
              <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                <View style={{ flex: 1 }}>
                  {cardQuote && (
                    <View style={{ flexDirection: 'row', gap: 6, backgroundColor: '#FBE3D3', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 6, marginBottom: 8 }}>
                      <Feather name="corner-down-right" size={12} color="#9a5b36" style={{ marginTop: 2 }} />
                      <Text numberOfLines={2} style={{ flex: 1, fontFamily: 'Inter_400Regular', fontSize: 12, lineHeight: 17, color: '#9a5b36' }}>{cardQuote}</Text>
                    </View>
                  )}
                  {cardQuestion && (
                    <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 12, lineHeight: 17, color: '#C2410C' }}>{cardQuestion}</Text>
                  )}
                </View>
                <Pressable onPress={clearAll} hitSlop={12} accessibilityLabel="Close and clear this conversation" style={{ padding: 2 }}>
                  <Feather name="x" size={16} color="#a8a29e" />
                </Pressable>
              </View>

              {sending && (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 }}>
                  <ActivityIndicator size="small" color={ORANGE} />
                  <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#78716c' }}>Thinking about your month…</Text>
                </View>
              )}

              {!sending && notice && (
                <View style={{ marginTop: 10 }}>
                  <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 13, color: ORANGE }}>{NOTICE_COPY[notice].title}</Text>
                  <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12, color: '#78716c', marginTop: 2 }}>{NOTICE_COPY[notice].body}</Text>
                  {notice !== 'limit' && current && (
                    <Pressable onPress={() => send(current.question, current.quote)} style={{ alignSelf: 'flex-start', marginTop: 8 }}>
                      <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 13, color: '#C2410C' }}>Try again</Text>
                    </Pressable>
                  )}
                </View>
              )}

              {!sending && !notice && answer && (
                <ScrollView style={{ maxHeight: height * 0.3, marginTop: 8 }} showsVerticalScrollIndicator={false} nestedScrollEnabled>
                  <BoldText text={answer} style={{ fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 22, color: '#292524' }} />
                </ScrollView>
              )}
            </View>
          )}

          <Animated.View style={[{
            minHeight: ICON_SIZE, borderRadius: ICON_SIZE / 2, borderWidth: 1, backgroundColor: '#ffffff',
            shadowColor: '#1c1917', shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.22, shadowRadius: 12, elevation: 9,
          }, barStyle]}>
            <View style={{ borderRadius: ICON_SIZE / 2, overflow: 'hidden', minHeight: ICON_SIZE - 2 }}>
            {shown && (
              <Animated.View style={[{ width: barWidth, paddingLeft: 14, paddingRight: 7, paddingVertical: 6 }, contentStyle]}>
                {quote && (
                  <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6, backgroundColor: '#FBE3D3', borderRadius: 12, paddingHorizontal: 9, paddingVertical: 6, marginTop: 4, marginBottom: 4, marginRight: 7 }}>
                    <Feather name="corner-down-right" size={12} color="#9a5b36" style={{ marginTop: 2 }} />
                    <Text numberOfLines={2} style={{ flex: 1, fontFamily: 'Inter_400Regular', fontSize: 12, lineHeight: 17, color: '#9a5b36' }}>{quote}</Text>
                    <Pressable onPress={() => setQuote(null)} hitSlop={10} accessibilityLabel="Remove the attached passage">
                      <Feather name="x" size={13} color="#9a5b36" />
                    </Pressable>
                  </View>
                )}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons name="sparkles" size={17} color={ORANGE} />
                  <TextInput
                    ref={inputRef}
                    value={text}
                    onChangeText={setText}
                    autoFocus
                    multiline
                    placeholder={turns.length ? 'Ask a follow-up' : 'Ask about this month'}
                    placeholderTextColor="#a8a29e"
                    selectionColor={ORANGE}
                    cursorColor={ORANGE}
                    returnKeyType="send"
                    submitBehavior="blurAndSubmit"
                    onSubmitEditing={() => send()}
                    onBlur={() => {
                      // Tapping outside an empty box tucks it away. Ignored right
                      // after opening, and while the page is being dragged (the
                      // scroll distance decides then).
                      if (Date.now() - openedAt.current < 500 || dragging.current) return;
                      if (latest.current.open && canCollapse()) closeBox();
                    }}
                    style={{ flex: 1, fontFamily: 'Inter_400Regular', fontSize: 15, lineHeight: 20, color: '#292524', maxHeight: 96, paddingVertical: 8 }}
                  />
                  {hasDraft && !showCard && (
                    <Pressable onPress={clearAll} hitSlop={10} accessibilityLabel="Clear and close">
                      <Feather name="x" size={16} color="#a8a29e" />
                    </Pressable>
                  )}
                  <Pressable
                    onPress={() => send()}
                    accessibilityLabel="Send question"
                    style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: text.trim() && !sending ? ORANGE : '#F7C9B0', alignItems: 'center', justifyContent: 'center' }}>
                    <Feather name="arrow-up" size={17} color="#ffffff" />
                  </Pressable>
                </View>
              </Animated.View>
            )}
            </View>

            {!open && (
              <Animated.View style={[{ position: 'absolute', top: 0, right: 0, width: ICON_SIZE, height: ICON_SIZE }, iconStyle]}>
                <Pressable
                  onPress={openBox}
                  accessibilityRole="button"
                  accessibilityLabel="Ask about this reflection"
                  style={{ width: ICON_SIZE, height: ICON_SIZE, alignItems: 'center', justifyContent: 'center' }}>
                  <Ionicons name="sparkles" size={22} color="#ffffff" />
                </Pressable>
              </Animated.View>
            )}
          </Animated.View>
        </Animated.View>
      </View>
    );
  },
);
