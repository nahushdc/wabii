import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useAudioRecorder as useLiveAudioRecorder } from '@siteed/audio-studio';
import { AudioModule } from 'expo-audio';
import { useSharedValue } from 'react-native-reanimated';
import { supabase } from '@/lib/supabase';
import { VoiceStreamManager, VoicePath, VoiceSocket } from '@/lib/voice-stream';
import { playRecordingStoppedAlert } from '@/lib/voice-alert';
import { isPretendingOffline } from '@/lib/dev-tools';
import { isOnline } from '@/lib/connectivity';
import { recordVoiceTiming } from '@/lib/voice-timing';
import { trackVoiceJournaling, type VoiceSurface } from '@/lib/analytics';

// English-only (Nova-3 monolingual) for now — the multilingual/code-switching
// model is noticeably slower, and English-only is also more accurate when
// there's no code-switching to actually handle.
function getSpeechLanguage(): 'multi' | 'en' {
  return 'en';
}

// Lookup table (O(1) per char) instead of chars.indexOf() (O(64) per char) —
// this runs on every audio chunk on the streaming hot path (4x/sec), so the
// naive version was slow enough to visibly lag live transcription.
const BASE64_DECODE_TABLE = (() => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < chars.length; i++) table[chars.charCodeAt(i)] = i;
  return table;
})();

function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/[^A-Za-z0-9+/]/g, '');
  const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let byteIndex = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const e1 = BASE64_DECODE_TABLE[clean.charCodeAt(i)];
    const e2 = BASE64_DECODE_TABLE[clean.charCodeAt(i + 1)];
    const c3 = clean.charCodeAt(i + 2);
    const c4 = clean.charCodeAt(i + 3);
    const e3 = Number.isNaN(c3) ? -1 : BASE64_DECODE_TABLE[c3];
    const e4 = Number.isNaN(c4) ? -1 : BASE64_DECODE_TABLE[c4];
    bytes[byteIndex++] = (e1 << 2) | (e2 >> 4);
    if (e3 >= 0) bytes[byteIndex++] = ((e2 & 15) << 4) | (e3 >> 2);
    if (e4 >= 0) bytes[byteIndex++] = ((e3 & 3) << 6) | e4;
  }
  return bytes.subarray(0, byteIndex);
}

export type TranscriptWord = { word: string; confidence: number };

// What went wrong, so the screen can show the right message and the right button.
export type DictationErrorKind = 'offline' | 'stopped' | 'mic' | 'unreachable' | 'other';

// Plain sentences for screens that show the error as text.
const ERROR_TEXT: Record<DictationErrorKind, string> = {
  offline: 'Not connected to the internet. Retry or type instead.',
  stopped: 'Dictation stopped. Tap to continue speaking.',
  mic: 'Microphone is off. Allow it in Settings.',
  unreachable: 'The mic is having a moment. Retry or type instead.',
  other: "Dictation isn't available. Retry or type instead.",
};

// How long each route gets to open before the next one is tried.
const RELAY_CONNECT_MS = 4000;
const DIRECT_TOKEN_MS = 2500;
const DIRECT_CONNECT_MS = 3000;

// Same settings the relay uses. mip_opt_out keeps Deepgram from using anyone's
// voice to improve its own models.
function deepgramUrl(language: string) {
  return `wss://api.deepgram.com/v1/listen?model=nova-3&language=${language}` +
    `&encoding=linear16&sample_rate=16000&channels=1` +
    `&punctuate=true&smart_format=true&interim_results=true&endpointing=100&mip_opt_out=true`;
}

// Opens a live-transcription connection and resolves once it is open.
// 'direct': straight to Deepgram with a one-time key (no 150-second limit).
// 'relay': through our server function, kept as the fallback.
async function openSocket(path: VoicePath, language: string): Promise<VoiceSocket> {
  // The owner's offline test switch also covers voice, which uses WebSockets.
  if (await isPretendingOffline()) throw new Error('Could not connect for live transcription.');
  let socket: WebSocket;
  let openTimeoutMs: number;
  if (path === 'direct') {
    // The backup route: a one-time key, then straight to Deepgram.
    const tokenCall = supabase.functions.invoke('deepgram-token');
    const { data, error } = await Promise.race([
      tokenCall,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Timed out getting a voice key.')), DIRECT_TOKEN_MS)),
    ]);
    if (error || !data?.access_token) throw new Error('Could not start live transcription.');
    socket = new WebSocket(deepgramUrl(language), ['bearer', data.access_token]);
    openTimeoutMs = DIRECT_CONNECT_MS;
  } else {
    // The main route: through our server, which holds audio until Deepgram is ready.
    const { data: { session } } = await supabase.auth.getSession();
    const wsUrl = `${process.env.EXPO_PUBLIC_SUPABASE_URL!.replace(/^http/, 'ws')}/functions/v1/transcribe-voice-live?token=${encodeURIComponent(session?.access_token ?? '')}&language=${language}`;
    socket = new WebSocket(wsUrl);
    openTimeoutMs = RELAY_CONNECT_MS;
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      try { socket.close(); } catch {}
      reject(new Error('Timed out connecting for live transcription.'));
    }, openTimeoutMs);
    socket.onopen = () => { clearTimeout(timer); resolve(); };
    socket.onerror = () => { clearTimeout(timer); reject(new Error('Could not connect for live transcription.')); };
  });
  return socket as unknown as VoiceSocket;
}

// Loudest 20ms-window RMS in a little-endian PCM16 chunk (16kHz), normalized
// to [0,1]. Taking the loudest short window instead of the whole-chunk average
// keeps syllable onsets sharp — averaging a 100ms chunk smears them flat.
const LEVEL_WINDOW = 320;
function pcmLevel(bytes: Uint8Array): number {
  const sampleCount = bytes.length >> 1;
  let loudest = 0;
  for (let start = 0; start < sampleCount; start += LEVEL_WINDOW) {
    const end = Math.min(start + LEVEL_WINDOW, sampleCount);
    let sumSquares = 0;
    for (let i = start; i < end; i++) {
      let sample = bytes[i * 2] | (bytes[i * 2 + 1] << 8);
      if (sample >= 32768) sample -= 65536;
      sumSquares += sample * sample;
    }
    const rms = Math.sqrt(sumSquares / (end - start)) / 32768;
    if (rms > loudest) loudest = rms;
  }
  return loudest;
}

// Shared live-transcription engine (through our server relay, with a direct
// connection to Deepgram as the backup, kept alive by VoiceStreamManager) used by both
// the new-entry voice composer and dictation-into-existing-text (e.g. entry
// editing). `onFinalTranscript` fires with the FULL accumulated transcript
// for the current recording session each time a phrase finalizes — callers
// decide how to merge that into their own text state (replace vs. append).
// `analyticsSurface` names the screen for the voice-journaling adoption event;
// leave it out (e.g. onboarding) and no event is sent.
export function useLiveTranscription({ onFinalTranscript, analyticsSurface }: {
  onFinalTranscript: (fullSessionTranscript: string) => void;
  analyticsSurface?: VoiceSurface;
}) {
  const { startRecording: startLiveRecording, stopRecording: stopLiveRecording, isRecording, durationMs } = useLiveAudioRecorder();
  const [interimText, setInterimText] = useState('');
  const [error, setError] = useState('');
  const [errorKind, setErrorKind] = useState<DictationErrorKind | null>(null);
  // Whether the server can be reached; kept fresh so the mic is ready the moment it is tapped.
  const [offline, setOffline] = useState(false);
  const startingRef = useRef(false);
  const stoppingOnPurposeRef = useRef(false);
  const wasRecordingRef = useRef(false);
  // A Reanimated shared value instead of React state: the native metering
  // callback writes straight to it and the orb reads it on the UI thread, so
  // voice level never triggers a re-render of the screen (or waits behind
  // transcript/WebSocket work on the JS thread).
  const amplitude = useSharedValue(0);
  const peakRef = useRef(0.2);
  const [finalWords, setFinalWords] = useState<TranscriptWord[]>([]);
  const managerRef = useRef<VoiceStreamManager | null>(null);
  const finalTranscriptRef = useRef('');
  const finalWordsRef = useRef<TranscriptWord[]>([]);
  // When the mic actually started for this recording; cleared once reported.
  const recordingStartedAtRef = useRef<number | null>(null);

  // One voice-journaling event per recording, however it ends, if it ran 5s+.
  function reportVoiceUse(ended: 'stopped' | 'interrupted' | 'connection_lost') {
    const startedAt = recordingStartedAtRef.current;
    recordingStartedAtRef.current = null;
    if (!analyticsSurface || startedAt === null) return;
    trackVoiceJournaling({
      surface: analyticsSurface,
      seconds: (Date.now() - startedAt) / 1000,
      wordCount: finalTranscriptRef.current.split(/\s+/).filter(Boolean).length,
      ended,
    });
  }

  function fail(kind: DictationErrorKind, message?: string) {
    setErrorKind(kind);
    setError(message ?? ERROR_TEXT[kind]);
  }

  function dismissError() {
    setErrorKind(null);
    setError('');
  }

  // While the screen is open, keep checking the connection: the mic dims when
  // there isn't one, and an "offline" message clears itself when it returns.
  // Only while this screen is in front, so it doesn't keep checking in the background.
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      async function check() {
        const online = await isOnline(true);
        if (!alive) return;
        setOffline(!online);
        if (online) setErrorKind(kind => { if (kind === 'offline') { setError(''); return null; } return kind; });
      }
      check();
      const id = setInterval(check, 5000);
      return () => { alive = false; clearInterval(id); };
    }, [])
  );

  // Leaving the app ends the recording cleanly, and the text stays.
  const stopRef = useRef<() => Promise<unknown>>(async () => null);
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      if (next === 'background' && managerRef.current) void stopRef.current();
    });
    return () => sub.remove();
  }, []);

  // The recorder stopped by itself (a phone call, Siri, headphones changed):
  // say so, instead of leaving a timer running on a dead recording.
  useEffect(() => {
    if (isRecording) { wasRecordingRef.current = true; return; }
    if (!wasRecordingRef.current) return;
    wasRecordingRef.current = false;
    if (stoppingOnPurposeRef.current) { stoppingOnPurposeRef.current = false; return; }
    if (managerRef.current) void interrupted();
  }, [isRecording]);

  async function interrupted() {
    reportVoiceUse('interrupted');
    const manager = managerRef.current;
    managerRef.current = null;
    await manager?.stop().catch(() => {});
    setInterimText('');
    amplitude.value = 0;
    fail('stopped');
    playRecordingStoppedAlert();
  }

  function handleMessage(data: string) {
    try {
      const msg = JSON.parse(data);
      const alt = msg?.channel?.alternatives?.[0];
      const text = alt?.transcript ?? '';
      if (!text) return;

      if (msg.is_final) {
        finalTranscriptRef.current = `${finalTranscriptRef.current} ${text}`.trim();
        onFinalTranscript(finalTranscriptRef.current);
        const words: TranscriptWord[] = (alt?.words ?? []).map((w: any) => ({
          word: w.punctuated_word ?? w.word,
          confidence: typeof w.confidence === 'number' ? w.confidence : 1,
        }));
        finalWordsRef.current = [...finalWordsRef.current, ...words];
        setFinalWords(finalWordsRef.current);
        setInterimText('');
      } else {
        setInterimText(text);
      }
    } catch {
      // non-JSON / control frames — ignore
    }
  }

  // Every way of keeping the connection going has failed: stop recording and
  // make it unmistakable, so nobody keeps talking to a recording that ended.
  async function giveUp(kind: DictationErrorKind) {
    stoppingOnPurposeRef.current = true;
    reportVoiceUse('connection_lost');
    const manager = managerRef.current;
    managerRef.current = null;
    manager?.abort();
    try { await stopLiveRecording(); } catch {}
    setInterimText('');
    amplitude.value = 0;
    fail(kind);
    playRecordingStoppedAlert();
  }

  async function start() {
    if (startingRef.current || isRecording) return; // a second tap while starting does nothing
    startingRef.current = true;
    const tappedAt = Date.now();
    dismissError();
    setInterimText('');
    amplitude.value = 0;
    peakRef.current = 0.2;
    setFinalWords([]);
    finalTranscriptRef.current = '';
    finalWordsRef.current = [];
    recordingStartedAtRef.current = null;
    try {
      // No connection: say so straight away and don't start recording.
      if (!(await isOnline())) {
        setOffline(true);
        fail('offline');
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
        return;
      }
      setOffline(false);

      const { granted } = await AudioModule.requestRecordingPermissionsAsync();
      if (!granted) { fail('mic'); return; }

      const language = getSpeechLanguage();
      const manager = new VoiceStreamManager({
        paths: ['relay', 'direct'],
        connect: (path) => openSocket(path, language),
        onMessage: handleMessage,
        // A new connection starts clean: any half-finished phrase is gone.
        onSwitch: () => setInterimText(''),
        onGaveUp: () => { void giveUp('stopped'); },
      });
      managerRef.current = manager;
      // Connect in the background. The mic starts right now and what you say
      // is held until the connection is open, so tapping feels instant.
      manager.start().then(
        () => recordVoiceTiming({ connectedAfterMs: Date.now() - tappedAt, path: manager.stats().path }),
        () => { if (managerRef.current === manager) void giveUp('unreachable'); }
      );
      recordVoiceTiming({}, true);

      await startLiveRecording({
        sampleRate: 16000,
        channels: 1,
        encoding: 'pcm_16bit',
        // 100ms chunks. The native metering pipeline (enableProcessing) is
        // deliberately OFF: with it on, chunks arrived ~1s apart despite a
        // 250ms setting, so the orb level is computed from the streamed PCM
        // instead.
        interval: 100,
        output: { primary: { enabled: true, format: 'wav' } },
        onAudioStream: async (event) => {
          if (typeof event.data !== 'string') return;
          const bytes = base64ToBytes(event.data);
          managerRef.current?.send(bytes);

          const level = pcmLevel(bytes);
          // Noise gate: room hiss shouldn't move the waveform.
          const GATE = 0.006;
          if (level < GATE) { amplitude.value = 0; return; }
          // Adaptive normalization against the recent peak so quiet and loud
          // speakers both get the full range. Short decay keeps it adapting
          // quickly; the 0.8 curve preserves the gap between loud and soft
          // syllables (a square root flattens everything toward the middle).
          peakRef.current = Math.max(level, peakRef.current * 0.97, 0.05);
          const normalized = Math.min(1, (level - GATE) / (peakRef.current - GATE));
          amplitude.value = Math.pow(normalized, 0.8);
        },
      });
      recordingStartedAtRef.current = Date.now();
      recordVoiceTiming({ listeningAfterMs: Date.now() - tappedAt });
    } catch (e: any) {
      managerRef.current?.abort();
      managerRef.current = null;
      fail('other', e?.message ? `${e.message} Retry or type instead.` : undefined);
    } finally {
      startingRef.current = false;
    }
  }

  async function stop() {
    stoppingOnPurposeRef.current = true;
    try {
      const result = await stopLiveRecording();
      // Lets the last phrase, still unfinalized when you tap stop, come through
      // before the connection closes.
      const manager = managerRef.current;
      managerRef.current = null;
      if (manager) {
        await manager.stop();
        const stats = manager.stats();
        recordVoiceTiming({ handOffs: stats.handOffs, reconnects: stats.reconnects, path: stats.path });
      }
      setInterimText('');
      amplitude.value = 0;
      // After the last phrase has come through, so the word count includes it.
      reportVoiceUse('stopped');
      return result;
    } catch (e: any) {
      fail('other', e?.message ? `${e.message} Retry or type instead.` : undefined);
      return null;
    }
  }
  stopRef.current = stop;

  // The button inside the message: retry, continue speaking, or open Settings.
  async function noticeAction() {
    const kind = errorKind;
    if (kind === 'mic') { Linking.openSettings().catch(() => {}); return; }
    if (kind === 'offline') {
      const online = await isOnline(true);
      setOffline(!online);
      if (online) dismissError();
      else Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
      return;
    }
    dismissError();
    await start();
  }

  return {
    isRecording, connecting: false, interimText, error, errorKind, offline, durationMs, amplitude, finalWords,
    start, stop, dismissError, noticeAction,
  };
}
