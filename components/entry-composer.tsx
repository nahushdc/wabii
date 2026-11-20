import { ReactNode, useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, Pressable, ScrollView, Keyboard, LayoutAnimation, Platform, UIManager, useWindowDimensions } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { Feather } from '@expo/vector-icons';
import { TagPicker, SelectedTag } from '@/components/tag-picker';
import { VoiceMicControl } from '@/components/voice-pulse';
import { DictationNotice } from '@/components/dictation-notice';
import type { DictationErrorKind } from '@/hooks/use-live-transcription';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

export type Dictation = {
  isRecording: boolean;
  connecting: boolean;
  interimText: string;
  error: string;
  errorKind: DictationErrorKind | null;
  offline: boolean;
  dismissError: () => void;
  noticeAction: () => void;
  amplitude: SharedValue<number>;
  start: () => void;
  stop: () => void;
  cancel: () => void;
};

// The tab bar and plus button are hidden on the writing pages, so the composer
// only needs to clear the home indicator — and hugs the keyboard once it's up.
function useBottomInset() {
  const [keyboardVisible, setKeyboardVisible] = useState(false);

  useEffect(() => {
    // "Will" events fire alongside the keyboard's own slide animation and carry
    // its real duration/easing on iOS, so animating our layout off that event
    // (instead of "Did", which fires after the keyboard has already settled)
    // keeps our margin change in sync with the keyboard instead of jumping.
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const animateTo = (visible: boolean, duration?: number) => {
      LayoutAnimation.configureNext(
        LayoutAnimation.create(duration || 250, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity)
      );
      setKeyboardVisible(visible);
    };

    const showSub = Keyboard.addListener(showEvent, e => animateTo(true, e.duration));
    const hideSub = Keyboard.addListener(hideEvent, e => animateTo(false, e.duration));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  return keyboardVisible ? 12 : 32;
}

// The writing area and the controls under it (word count, tag button, mic with
// its notices), shared by a new entry and by editing an existing one so the two
// can't drift apart. Anything that belongs to only one of them (a writing
// prompt, say) goes in `topSlot`.
export function EntryComposer({
  content, setContent, tags, setTags, dictation, topSlot, autoFocus,
}: {
  content: string; setContent: (v: string) => void;
  tags: SelectedTag[]; setTags: (v: SelectedTag[]) => void;
  dictation: Dictation;
  topSlot?: ReactNode;
  // Put the cursor in the text when the composer first appears (editing).
  autoFocus?: boolean;
}) {
  const bottomInset = useBottomInset();
  const { width: windowWidth } = useWindowDimensions();
  const [tagOpen, setTagOpen] = useState(false);
  // The tag button sits just left of the centred mic: half the row, less the
  // mic's radius, a small gap and its own width.
  const tagButtonLeft = (windowWidth - 48) / 2 - 26 - 14 - 44;
  // While dictating, keep the newest words in view as the text grows.
  const dictationScrollRef = useRef<ScrollView>(null);
  const inputRef = useRef<TextInput>(null);
  const wordCount = content.trim() === '' ? 0 : content.trim().split(/\s+/).length;

  // Focus once when the composer appears, not every time the text field is
  // swapped back in after dictating (that would pop the keyboard up again).
  useEffect(() => {
    if (!autoFocus) return;
    const t = setTimeout(() => inputRef.current?.focus(), 150);
    return () => clearTimeout(t);
  }, [autoFocus]);

  return (
    <View style={{ flex: 1 }}>
      {topSlot}

      {/* Writing area — a bounded, flex:1 multiline input handles its own
          internal scrolling natively, which correctly responds to drag
          gestures over the text and keeps the cursor in view while typing.
          An unbounded auto-growing TextInput inside an outer ScrollView
          can't be dragged to scroll once it fills the screen, since the
          drag gesture is captured by the TextInput for cursor placement
          instead of reaching the ScrollView. */}
      {/* While dictating, content updates live from speech, so it's shown as
          read-only text instead of an editable field — editing it mid-dictation
          would fight with the incoming transcript. */}
      {dictation.isRecording ? (
        <ScrollView
          ref={dictationScrollRef}
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 16 }}
          onContentSizeChange={() => dictationScrollRef.current?.scrollToEnd({ animated: false })}>
          <Text style={{ fontSize: 18, fontFamily: 'Inter_400Regular', color: '#1c1917', lineHeight: 30 }}>
            {content}
            {dictation.interimText ? <Text style={{ color: '#a8a29e' }}>{content && !/\s$/.test(content) ? ' ' : ''}{dictation.interimText}</Text> : null}
          </Text>
        </ScrollView>
      ) : (
        <TextInput
          ref={inputRef}
          style={{
            flex: 1,
            paddingHorizontal: 24, paddingTop: 16, paddingBottom: 16,
            fontSize: 18, fontFamily: 'Inter_400Regular',
            color: '#1c1917', lineHeight: 30,
            textAlignVertical: 'top',
          }}
          placeholder="Say what you feel like"
          placeholderTextColor="#c4b9b0"
          value={content}
          onChangeText={setContent}
          multiline
        />
      )}

      {!dictation.isRecording && (
        <TagPicker selected={tags} onChange={setTags} open={tagOpen} onOpenChange={setTagOpen} hideTrigger />
      )}

      <View style={{ alignItems: 'center', paddingHorizontal: 24, paddingTop: 8, marginBottom: bottomInset }}>
        {dictation.errorKind ? (
          // The message takes the place of the recording controls, full width.
          <DictationNotice kind={dictation.errorKind} onDismiss={dictation.dismissError} onAction={dictation.noticeAction} />
        ) : (
          <>
            {!dictation.isRecording ? (
              <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12, color: '#c4b9b0', marginBottom: 8 }}>
                {`${wordCount} ${wordCount === 1 ? 'word' : 'words'}`}
              </Text>
            ) : null}
            <View style={{ width: '100%', alignItems: 'center' }}>
              {!dictation.isRecording && (
                <Animated.View
                  entering={FadeIn.duration(180)}
                  exiting={FadeOut.duration(100)}
                  style={{ position: 'absolute', left: tagButtonLeft, top: 4 }}>
                  <Pressable
                    onPress={() => setTagOpen(true)}
                    accessibilityRole="button"
                    accessibilityLabel="Add tags"
                    style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: '#f0ebe3', alignItems: 'center', justifyContent: 'center' }}>
                    <Feather name="tag" size={19} color="#a8a29e" />
                  </Pressable>
                </Animated.View>
              )}
              <VoiceMicControl
                isRecording={dictation.isRecording}
                connecting={dictation.connecting}
                amplitude={dictation.amplitude}
                onStart={dictation.start}
                onStop={dictation.stop}
                onCancel={dictation.cancel}
                offline={dictation.offline}
                failed={dictation.errorKind !== null}
              />
            </View>
          </>
        )}
      </View>
    </View>
  );
}
