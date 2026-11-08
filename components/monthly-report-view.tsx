import { useCallback, useRef, useState } from 'react';
import { View, Text, Pressable, TextInput, Modal, ActivityIndicator } from 'react-native';
import { Feather, Ionicons } from '@expo/vector-icons';
import { useLiveTranscription } from '@/hooks/use-live-transcription';
import type { FeelingCount, LifeAreaMood, MonthStats, MonthlyReport } from '@/lib/monthly-report';

// The monthly reflection, laid out as four short chapters. Every part is
// optional: a part with nothing to show is left out, and chapters are
// numbered from what is actually there.

const INK = '#2A2320';
const WARM_INK = '#4A3208';
const SOFT_INK = '#6B4A18';
const ORANGE = '#E8643A';
const DEEP_ORANGE = '#B04A22';
const PURPLE = '#5B3CA8';
const BLUE = '#2C5FA8';
const BLUE_SOFT = '#4A5A7A';
const ON_DARK = '#D9D3EC';
const DARK_LAVENDER = '#BFB3E8';
const CARD_RADIUS = 28;

const CORE_ICON: Record<string, keyof typeof Feather.glyphMap> = {
  joy: 'sun', love: 'heart', calm: 'wind', sad: 'cloud-rain', fear: 'alert-circle', angry: 'zap',
};

function areaIcon(area: string): keyof typeof Feather.glyphMap {
  const a = area.toLowerCase();
  if (/career|work|job/.test(a)) return 'briefcase';
  if (/relationship|family|friend|social|partner/.test(a)) return 'users';
  if (/self|worth|identity/.test(a)) return 'user';
  if (/habit|phone|screen|routine/.test(a)) return 'smartphone';
  if (/health|body|sleep|wellbeing/.test(a)) return 'heart';
  if (/money|financ/.test(a)) return 'dollar-sign';
  if (/home|house/.test(a)) return 'home';
  return 'circle';
}

const MOOD_CHIP: Record<LifeAreaMood, { bg: string; fg: string }> = {
  Heavy: { bg: '#E8643A26', fg: DEEP_ORANGE },
  Mixed: { bg: '#F3E3B8', fg: '#7A5A10' },
  Light: { bg: '#DDEBB5', fg: '#2E5A1E' },
};

const NEW_TAG_COLOURS = [BLUE, DEEP_ORANGE, '#7A5A10', PURPLE];

// Words on the page that can be highlighted to ask about them. A read-only
// TextInput is the only React Native text that reports what is selected.
function SelectableText({ id, text, style, onSelect }: {
  id: string; text: string; style: object; onSelect: (id: string, text: string, sel: { start: number; end: number }) => void;
}) {
  return (
    <TextInput
      multiline
      editable={false}
      scrollEnabled={false}
      selectionColor={ORANGE}
      onSelectionChange={e => onSelect(id, text, e.nativeEvent.selection)}
      style={[{ padding: 0, margin: 0 }, style]}>
      {text}
    </TextInput>
  );
}

function Pill({ bg, children, style }: { bg: string; children: React.ReactNode; style?: object }) {
  return <View style={[{ backgroundColor: bg, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 5 }, style]}>{children}</View>;
}

function StatChip({ value, label, valueColor, soft }: { value: string; label: string; valueColor: string; soft?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: soft ? '#FFFFFF80' : '#FFFFFF', borderRadius: 14, paddingHorizontal: 10, paddingVertical: 6 }}>
      <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 13, color: valueColor }}>{value}</Text>
      <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 12, color: BLUE_SOFT }}>{label}</Text>
    </View>
  );
}

function SeeMore({ shown, total, onPress, colour, bg }: { shown: boolean; total: number; onPress: () => void; colour: string; bg: string }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', backgroundColor: bg, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 8 }}>
      <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 13, color: colour }}>{shown ? 'Show fewer' : `See ${total} more`}</Text>
      <Feather name={shown ? 'chevron-up' : 'chevron-down'} size={14} color={colour} />
    </Pressable>
  );
}

function ChapterHeader({ number, title, onLayoutY }: { number: number; title: string; onLayoutY: (y: number) => void }) {
  return (
    <View onLayout={e => onLayoutY(e.nativeEvent.layout.y)} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 14, paddingHorizontal: 4 }}>
      <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 13, color: ORANGE }}>{String(number).padStart(2, '0')}</Text>
      <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 20, color: INK }}>{title}</Text>
      <View style={{ flex: 1, height: 1, backgroundColor: '#2A232026' }} />
    </View>
  );
}

function SectionHeader({ icon, badgeBg, label, labelColour, right, library }: {
  icon: keyof typeof Feather.glyphMap; badgeBg: string; label: string; labelColour: string; right?: React.ReactNode; library?: 'ionicons';
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: badgeBg, alignItems: 'center', justifyContent: 'center' }}>
        {library === 'ionicons'
          ? <Ionicons name={icon as any} size={15} color={labelColour} />
          : <Feather name={icon} size={15} color={labelColour} />}
      </View>
      <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 14, color: labelColour }}>{label}</Text>
      <View style={{ flex: 1 }} />
      {right}
    </View>
  );
}

// ---------- Wins: a box to say something good that went unwritten ----------

function WinBox({ onSave }: { onSave: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const baseRef = useRef('');
  const { isRecording, connecting, interimText, error, start, stop } = useLiveTranscription({
    onFinalTranscript: (session) => {
      const base = baseRef.current;
      setText(`${base}${base && session ? ' ' : ''}${session}`.trim());
    },
  });

  async function submit() {
    const value = text.trim();
    if (!value || saving) return;
    if (isRecording) stop();
    setSaving(true);
    const ok = await onSave(value);
    setSaving(false);
    if (ok) { setSaved(true); setText(''); }
  }

  if (saved) {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#DDEBB5', borderRadius: 18, padding: 14 }}>
        <Feather name="check-circle" size={16} color="#2E5A1E" />
        <Text style={{ flex: 1, fontFamily: 'Inter_500Medium', fontSize: 14, color: '#2E3A12' }}>
          Saved to your journal as a win. Nice one.
        </Text>
      </View>
    );
  }

  const shown = isRecording && interimText ? `${text}${text ? ' ' : ''}${interimText}` : text;
  return (
    <View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#F6EFE6', borderRadius: 26, minHeight: 52, paddingLeft: 16, paddingRight: 6 }}>
        <Feather name="edit-3" size={16} color="#8A7B6E" />
        <TextInput
          value={shown}
          onChangeText={setText}
          editable={!isRecording && !saving}
          placeholder="Tell us about a win…"
          placeholderTextColor="#8A7B6E"
          multiline
          style={{ flex: 1, fontFamily: 'Inter_400Regular', fontSize: 14, color: INK, paddingVertical: 14, maxHeight: 120 }}
        />
        {text.trim().length > 0 && !isRecording ? (
          <Pressable onPress={submit} disabled={saving} accessibilityLabel="Save this win" style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: ORANGE, alignItems: 'center', justifyContent: 'center' }}>
            {saving ? <ActivityIndicator size="small" color="#ffffff" /> : <Feather name="arrow-up" size={18} color="#ffffff" />}
          </Pressable>
        ) : (
          <Pressable
            onPress={isRecording ? stop : () => { baseRef.current = text; start(); }}
            disabled={connecting}
            accessibilityLabel={isRecording ? 'Stop recording' : 'Say it out loud'}
            style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: isRecording ? '#ef4444' : connecting ? '#d6cfc6' : ORANGE, alignItems: 'center', justifyContent: 'center' }}>
            {connecting ? <ActivityIndicator size="small" color="#ffffff" /> : <Feather name={isRecording ? 'square' : 'mic'} size={17} color="#ffffff" />}
          </Pressable>
        )}
      </View>
      {!!error && <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12, color: '#b91c1c', marginTop: 6 }}>{error}</Text>}
      <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12, color: '#8A7B6E', marginTop: 8 }}>
        Saved as a journal entry, tagged Win.
      </Text>
    </View>
  );
}

// ---------- The whole report ----------

export type ReportViewProps = {
  report: MonthlyReport;
  stats: MonthStats | null;
  feelings: FeelingCount[];
  monthLabel: string;       // "October 2026"
  monthName: string;        // "October"
  onBack: () => void;
  onJump: (y: number) => void;
  onAsk: (quote: string) => void;
  onSelect: (id: string, text: string, sel: { start: number; end: number }) => void;
  onSaveWin: (text: string) => Promise<boolean>;
};

export function MonthlyReportView({ report, stats, feelings, monthLabel, monthName, onBack, onJump, onAsk, onSelect, onSaveWin }: ReportViewProps) {
  const [showAllFeelings, setShowAllFeelings] = useState(false);
  const [showAllPatterns, setShowAllPatterns] = useState(false);
  const [showAllNew, setShowAllNew] = useState(false);
  const [indexOpen, setIndexOpen] = useState(false);
  const offsets = useRef<Record<string, number>>({});
  const setOffset = useCallback((key: string) => (y: number) => { offsets.current[key] = y; }, []);

  const hasStats = !!stats && stats.entries > 0;
  const hasMonth = hasStats || !!report.mood || !!report.pullQuote || report.lifeAreas.length > 0 || !!report.landed || report.winsMissing;
  const hasFeelings = feelings.length > 0;
  const hasPatterns = report.patterns.length > 0;
  const hasNew = report.newItems.length > 0;
  const hasNext = report.pursuits.length > 0;

  const chapters: { key: string; title: string }[] = [];
  if (hasMonth) chapters.push({ key: 'month', title: 'The month' });
  if (hasFeelings) chapters.push({ key: 'felt', title: 'How it felt' });
  if (hasPatterns || hasNew) chapters.push({ key: 'patterns', title: 'What keeps showing up' });
  if (hasNext) chapters.push({ key: 'next', title: "What's next" });
  const numberOf = (key: string) => chapters.findIndex(c => c.key === key) + 1;

  const feelingRows = showAllFeelings ? feelings : feelings.slice(0, 4);
  const patternRows = showAllPatterns ? report.patterns : report.patterns.slice(0, 3);
  const newRows = showAllNew ? report.newItems : report.newItems.slice(0, 4);

  return (
    <View style={{ paddingHorizontal: 20, paddingBottom: 20, gap: 16 }}>
      {/* Nav */}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Pressable onPress={onBack} accessibilityLabel="Back" style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <Feather name="arrow-left" size={22} color={INK} />
          </Pressable>
          <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 24, color: INK }}>{monthLabel}</Text>
        </View>
        {chapters.length > 1 && (
          <Pressable onPress={() => setIndexOpen(true)} accessibilityLabel="Jump to a chapter" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#FFFFFF', borderRadius: 22, height: 44, paddingHorizontal: 16 }}>
            <Feather name="list" size={16} color={INK} />
            <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 13, color: INK }}>Index</Text>
          </Pressable>
        )}
      </View>

      {/* 01 The month */}
      {hasMonth && (
        <>
          <ChapterHeader number={numberOf('month')} title="The month" onLayoutY={setOffset('month')} />

          {hasStats && stats && (
            <View style={{ gap: 12 }}>
              <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 20, color: INK }}>Wins of the month</Text>
              <View style={{ backgroundColor: '#DDEBB5', borderRadius: CARD_RADIUS, padding: 22, gap: 18 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Feather name="award" size={16} color="#2E3A12" />
                  <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 11, letterSpacing: 0.8, color: '#2E3A12' }}>CONSISTENCY</Text>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
                  <View style={{ flex: 1, gap: 8 }}>
                    <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 34, lineHeight: 40, color: '#2E3A12' }}>{stats.headline}</Text>
                    <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19, color: '#3F4F20' }}>{stats.caption}</Text>
                  </View>
                  <View style={{ gap: 6 }} accessibilityLabel={`${stats.daysShowedUp} of ${stats.daysInMonth} days written`}>
                    {stats.weeks.map((week, wi) => (
                      <View key={wi} style={{ flexDirection: 'row', gap: 6 }}>
                        {week.map((day, di) => (
                          <View key={di} style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: day === null ? 'transparent' : day ? '#3F5A1A' : '#2E3A1224' }} />
                        ))}
                      </View>
                    ))}
                  </View>
                </View>
                <View style={{ height: 1, backgroundColor: '#2E3A1224' }} />
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  {[
                    { v: String(stats.entries), l: stats.entries === 1 ? 'journal entry' : 'journal entries' },
                    { v: stats.words.toLocaleString('en-US'), l: 'words written' },
                    { v: `${stats.daysShowedUp} of ${stats.daysInMonth}`, l: 'days you showed up' },
                  ].map(item => (
                    <View key={item.l} style={{ gap: 2 }}>
                      <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 24, color: '#2E3A12' }}>{item.v}</Text>
                      <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 12, color: '#3F4F20' }}>{item.l}</Text>
                    </View>
                  ))}
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#FFFFFF80', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 12 }}>
                  <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: '#E8643A1F', alignItems: 'center', justifyContent: 'center' }}>
                    <Feather name="heart" size={14} color={ORANGE} />
                  </View>
                  <Text style={{ flex: 1, fontFamily: 'Inter_500Medium', fontSize: 14, lineHeight: 20, color: '#2E3A12' }}>{stats.appreciation}</Text>
                </View>
              </View>
            </View>
          )}

          {report.mood && (
            <View style={{ backgroundColor: '#2A2240', borderRadius: 24, padding: 22, gap: 14 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Feather name="activity" size={14} color={DARK_LAVENDER} />
                <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 11, letterSpacing: 0.8, color: DARK_LAVENDER }}>OVERALL MOOD</Text>
              </View>
              <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 30, lineHeight: 36, color: '#FFFFFF' }}>{report.mood.word}</Text>
              {!!report.mood.caption && (
                <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 21, color: ON_DARK }}>{report.mood.caption}</Text>
              )}
              {report.mood.score !== null && (
                <View style={{ gap: 6 }}>
                  <View style={{ height: 18, justifyContent: 'center' }}>
                    <View style={{ height: 8, borderRadius: 4, backgroundColor: '#FFFFFF26' }} />
                    <View style={{ position: 'absolute', left: 0, width: `${Math.round(report.mood.score * 100)}%`, height: 8, borderRadius: 4, backgroundColor: DARK_LAVENDER }} />
                    <View style={{ position: 'absolute', left: `${Math.round(report.mood.score * 100)}%`, marginLeft: -9, width: 18, height: 18, borderRadius: 9, backgroundColor: '#FFFFFF' }} />
                  </View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 11, color: DARK_LAVENDER }}>Heavy</Text>
                    <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 11, color: DARK_LAVENDER }}>Light</Text>
                  </View>
                </View>
              )}
            </View>
          )}

          {(!!report.pullQuote || report.lifeAreas.length > 0 || !!report.landed || report.winsMissing) && (
            <View style={{ backgroundColor: '#FFFFFF', borderRadius: CARD_RADIUS, padding: 22, gap: 18 }}>
              <SectionHeader icon="sun" badgeBg="#FBE8C0" label="A month in view" labelColour="#8A5A10" />
              {!!report.pullQuote && (
                <SelectableText id="quote" text={report.pullQuote} onSelect={onSelect}
                  style={{ fontFamily: 'Inter_700Bold', fontSize: 25, lineHeight: 32, color: WARM_INK }} />
              )}

              {!!report.weighed && !!report.felt && (
                <>
                  <View style={{ height: 1, backgroundColor: '#4A320026' }} />
                  <View style={{ flexDirection: 'row', gap: 14 }}>
                    <View style={{ flex: 1, gap: 10 }}>
                      <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: '#B04A221F', alignItems: 'center', justifyContent: 'center' }}>
                        <Feather name="sliders" size={16} color={DEEP_ORANGE} />
                      </View>
                      <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 10, letterSpacing: 1.2, color: DEEP_ORANGE }}>WHAT YOU WEIGHED</Text>
                      <SelectableText id="weighed" text={report.weighed} onSelect={onSelect}
                        style={{ fontFamily: 'Inter_600SemiBold', fontSize: 14, lineHeight: 19, color: WARM_INK }} />
                    </View>
                    <View style={{ width: 1, backgroundColor: '#4A320026' }} />
                    <View style={{ flex: 1, gap: 10 }}>
                      <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: '#5B3CA81F', alignItems: 'center', justifyContent: 'center' }}>
                        <Feather name="heart" size={16} color={PURPLE} />
                      </View>
                      <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 10, letterSpacing: 1.2, color: PURPLE }}>WHAT YOU FELT</Text>
                      <SelectableText id="felt" text={report.felt} onSelect={onSelect}
                        style={{ fontFamily: 'Inter_600SemiBold', fontSize: 14, lineHeight: 19, color: WARM_INK }} />
                    </View>
                  </View>
                </>
              )}

              {report.lifeAreas.length > 0 && (
                <>
                  <View style={{ height: 1, backgroundColor: '#4A320026' }} />
                  <View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                      <Feather name="grid" size={13} color="#8A5A10" />
                      <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 11, letterSpacing: 0.8, color: '#8A5A10' }}>ACROSS YOUR LIFE</Text>
                    </View>
                    {report.lifeAreas.map((item, i) => {
                      const chip = MOOD_CHIP[item.mood];
                      return (
                        <View key={item.area} style={{ flexDirection: 'row', gap: 12, paddingVertical: 12, paddingBottom: i === report.lifeAreas.length - 1 ? 0 : 12, borderBottomWidth: i === report.lifeAreas.length - 1 ? 0 : 1, borderBottomColor: '#4A320022' }}>
                          <View style={{ width: 36, height: 36, borderRadius: 12, backgroundColor: '#F6EFE6', alignItems: 'center', justifyContent: 'center' }}>
                            <Feather name={areaIcon(item.area)} size={16} color={WARM_INK} />
                          </View>
                          <View style={{ flex: 1, gap: 3 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                              <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 15, color: WARM_INK }}>{item.area}</Text>
                              <View style={{ backgroundColor: chip.bg, borderRadius: 10, paddingHorizontal: 9, paddingVertical: 3 }}>
                                <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 11, color: chip.fg }}>{item.mood}</Text>
                              </View>
                            </View>
                            <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 18, color: SOFT_INK }}>{item.insight}</Text>
                          </View>
                        </View>
                      );
                    })}
                  </View>
                </>
              )}

              {!!report.landed && (
                <>
                  <View style={{ height: 1, backgroundColor: '#4A320026' }} />
                  <View style={{ gap: 10 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Feather name="map-pin" size={13} color={DEEP_ORANGE} />
                      <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 11, letterSpacing: 0.8, color: DEEP_ORANGE }}>WHERE IT LANDED</Text>
                    </View>
                    <View style={{ borderLeftWidth: 3, borderLeftColor: ORANGE, paddingLeft: 14, paddingVertical: 2, gap: 8 }}>
                      <SelectableText id="landed" text={report.landed.headline} onSelect={onSelect}
                        style={{ fontFamily: 'Inter_700Bold', fontSize: 21, lineHeight: 28, color: WARM_INK }} />
                      {!!report.landed.closing && (
                        <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 21, color: SOFT_INK }}>{report.landed.closing}</Text>
                      )}
                    </View>
                  </View>
                </>
              )}

              {report.winsMissing && (
                <>
                  <View style={{ height: 1, backgroundColor: '#4A320026' }} />
                  <View style={{ gap: 12 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                      <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: '#DDEBB5', alignItems: 'center', justifyContent: 'center' }}>
                        <Feather name="award" size={16} color="#2E3A12" />
                      </View>
                      <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 16, color: WARM_INK }}>Where are the wins?</Text>
                    </View>
                    <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 21, color: SOFT_INK }}>
                      {report.winsNote || `Mostly the hard moments made it into your entries this month. Good things often go unwritten, not unlived. What went well in ${monthName}, even something small?`}
                    </Text>
                    <WinBox onSave={onSaveWin} />
                  </View>
                </>
              )}
            </View>
          )}
        </>
      )}

      {/* 02 How it felt */}
      {hasFeelings && (
        <>
          <ChapterHeader number={numberOf('felt')} title="How it felt" onLayoutY={setOffset('felt')} />
          <View style={{ backgroundColor: '#D6E6F5', borderRadius: CARD_RADIUS, padding: 22, gap: 16 }}>
            <SectionHeader icon="heart" badgeBg="#FFFFFF" label="Feelings" labelColour={BLUE}
              right={<Pill bg={BLUE}><Text style={{ fontFamily: 'Inter_700Bold', fontSize: 12, color: '#FFFFFF' }}>{feelings.length}</Text></Pill>} />
            <View>
              {feelingRows.map((f, i) => {
                const note = report.feelingNotes[f.name.toLowerCase()];
                const last = i === feelingRows.length - 1;
                return (
                  <Pressable
                    key={f.name}
                    onPress={() => onAsk(`${f.name}${note ? `: ${note}` : ''}`)}
                    accessibilityHint="Ask about this feeling"
                    style={{ flexDirection: 'row', gap: 14, paddingVertical: 14, paddingBottom: last && feelings.length <= 4 ? 0 : 14, borderBottomWidth: last ? 0 : 1, borderBottomColor: '#2C5FA829' }}>
                    <View style={{ width: 40, height: 40, borderRadius: 14, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' }}>
                      <Feather name={(f.coreId && CORE_ICON[f.coreId]) || 'circle'} size={18} color={BLUE} />
                    </View>
                    <View style={{ flex: 1, gap: 3 }}>
                      {i === 0 && f.month > 1 && (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', backgroundColor: '#2C5FA81F', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 }}>
                          <Feather name="trending-up" size={11} color={BLUE} />
                          <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 10, color: BLUE }}>MOST FREQUENT</Text>
                        </View>
                      )}
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 16, color: INK }}>{f.name.toLowerCase()}</Text>
                        {f.isNew && (
                          <View style={{ backgroundColor: BLUE, borderRadius: 8, paddingHorizontal: 7, paddingVertical: 3 }}>
                            <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 9, color: '#FFFFFF' }}>NEW</Text>
                          </View>
                        )}
                      </View>
                      {!!note && <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20, color: BLUE_SOFT }}>{note}</Text>}
                      <View style={{ flexDirection: 'row', gap: 8, paddingTop: 6 }}>
                        <StatChip value={`x${f.month}`} label="this month" valueColor={PURPLE} />
                        <StatChip value={`x${f.allTime}`} label="all time" valueColor={INK} soft />
                      </View>
                    </View>
                  </Pressable>
                );
              })}
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              {feelings.length > 4 && (
                <SeeMore shown={showAllFeelings} total={feelings.length - 4} onPress={() => setShowAllFeelings(v => !v)} colour={BLUE} bg="#FFFFFF99" />
              )}
              <Text style={{ flex: 1, fontFamily: 'Inter_400Regular', fontSize: 12, color: BLUE_SOFT }}>Tap any feeling to ask about it</Text>
            </View>
          </View>
        </>
      )}

      {/* 03 What keeps showing up */}
      {(hasPatterns || hasNew) && (
        <>
          <ChapterHeader number={numberOf('patterns')} title="What keeps showing up" onLayoutY={setOffset('patterns')} />
          {hasPatterns && (
            <View style={{ backgroundColor: '#2A2240', borderRadius: CARD_RADIUS, padding: 22, gap: 16 }}>
              <SectionHeader icon="repeat" badgeBg="#FFFFFF1F" label="Patterns I noticed" labelColour="#D9CFFF"
                right={<Pill bg="#FFFFFF"><Text style={{ fontFamily: 'Inter_700Bold', fontSize: 12, color: '#2A1A12' }}>{report.patterns.length}</Text></Pill>} />
              <View>
                {patternRows.map((p, i) => {
                  const last = i === patternRows.length - 1;
                  return (
                    <Pressable
                      key={`${i}-${p.title}`}
                      onPress={() => onAsk(p.body ? `${p.title}. ${p.body}` : p.title)}
                      accessibilityHint="Ask about this pattern"
                      style={{ flexDirection: 'row', gap: 14, paddingVertical: 16, paddingBottom: last && report.patterns.length <= 3 ? 0 : 16, borderBottomWidth: last ? 0 : 1, borderBottomColor: '#FFFFFF1F' }}>
                      <View style={{ width: 38, gap: 6 }}>
                        <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 26, color: '#FF8A5B' }}>{String(i + 1).padStart(2, '0')}</Text>
                        {p.isNew && (
                          <View style={{ alignSelf: 'flex-start', backgroundColor: '#FFFFFF', borderRadius: 8, paddingHorizontal: 7, paddingVertical: 3 }}>
                            <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 9, color: '#BD4408' }}>NEW</Text>
                          </View>
                        )}
                      </View>
                      <View style={{ flex: 1, gap: 6 }}>
                        {i === 0 && p.months > 1 && (
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', backgroundColor: '#FF8A5B26', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 }}>
                            <Feather name="trending-up" size={11} color="#FF8A5B" />
                            <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 10, color: '#FF8A5B' }}>MOST PERSISTENT</Text>
                          </View>
                        )}
                        <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 16, lineHeight: 22, color: '#FFFFFF' }}>{p.title}</Text>
                        {!!p.body && <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20, color: ON_DARK }}>{p.body}</Text>}
                        {p.months > 1 && (
                          <View style={{ flexDirection: 'row', paddingTop: 6 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#FFFFFF14', borderRadius: 14, paddingHorizontal: 10, paddingVertical: 6 }}>
                              <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 13, color: '#FFFFFF' }}>{p.months}</Text>
                              <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 12, color: DARK_LAVENDER }}>months in a row</Text>
                            </View>
                          </View>
                        )}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                {report.patterns.length > 3 && (
                  <SeeMore shown={showAllPatterns} total={report.patterns.length - 3} onPress={() => setShowAllPatterns(v => !v)} colour="#FFFFFF" bg="#FFFFFF24" />
                )}
                <Text style={{ flex: 1, fontFamily: 'Inter_400Regular', fontSize: 12, color: DARK_LAVENDER }}>Tap any pattern to ask about it</Text>
              </View>
            </View>
          )}

          {hasNew && (
            <View style={{ backgroundColor: '#E6DCF3', borderRadius: CARD_RADIUS, padding: 22, gap: 16 }}>
              <SectionHeader icon="sunrise" badgeBg="#DDEBB5" label="New this period" labelColour="#2E5A1E"
                right={<Pill bg={PURPLE}><Text style={{ fontFamily: 'Inter_700Bold', fontSize: 12, color: '#FFFFFF' }}>{report.newItems.length} new</Text></Pill>} />
              <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20, color: '#5A4A7A' }}>Things that surfaced for the first time this month.</Text>
              <View>
                {newRows.map((item, i) => {
                  const last = i === newRows.length - 1;
                  return (
                    <View key={`${i}-${item.text}`} style={{ flexDirection: 'row', gap: 14, paddingVertical: 14, paddingBottom: last && report.newItems.length <= 4 ? 0 : 14, borderBottomWidth: last ? 0 : 1, borderBottomColor: '#5B3CA829' }}>
                      <View style={{ width: 40, height: 40, borderRadius: 14, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' }}>
                        <Feather name={areaIcon(item.category)} size={18} color={NEW_TAG_COLOURS[i % NEW_TAG_COLOURS.length]} />
                      </View>
                      <View style={{ flex: 1, gap: 3 }}>
                        <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 10, letterSpacing: 0.6, color: NEW_TAG_COLOURS[i % NEW_TAG_COLOURS.length] }}>{item.category.toUpperCase()}</Text>
                        <Text style={{ fontFamily: 'Inter_500Medium', fontSize: 15, lineHeight: 21, color: INK }}>{item.text}</Text>
                      </View>
                    </View>
                  );
                })}
              </View>
              {report.newItems.length > 4 && (
                <SeeMore shown={showAllNew} total={report.newItems.length - 4} onPress={() => setShowAllNew(v => !v)} colour={PURPLE} bg="#FFFFFF99" />
              )}
            </View>
          )}
        </>
      )}

      {/* 04 What's next */}
      {hasNext && (
        <>
          <ChapterHeader number={numberOf('next')} title="What's next" onLayoutY={setOffset('next')} />
          <View style={{ backgroundColor: '#FFFFFF', borderRadius: CARD_RADIUS, padding: 22, gap: 18 }}>
            <SectionHeader icon="compass" badgeBg="#FBE3D3" label="Your pursuits this month" labelColour={DEEP_ORANGE} />
            {report.pursuits.map((p, i) => (
              <View key={`${i}-${p.name}`} style={{ gap: 8 }}>
                {!!p.name && <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 15, lineHeight: 21, color: INK }}>{p.name}</Text>}
                {p.insights.length === 0 ? (
                  <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 14, color: '#8A7B6E' }}>No new things this month.</Text>
                ) : (
                  <View style={{ backgroundColor: '#FDF1EA', borderRadius: 18, padding: 14, gap: 10 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Ionicons name="sparkles" size={14} color={DEEP_ORANGE} />
                      <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 12, color: DEEP_ORANGE }}>
                        {p.name ? `${p.insights.length} new ${p.insights.length === 1 ? 'insight' : 'insights'}` : 'What I noticed'}
                      </Text>
                    </View>
                    {p.insights.map((t, ti) => (
                      <View key={ti} style={{ flexDirection: 'row', gap: 10 }}>
                        <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 12, color: DEEP_ORANGE, width: 14, paddingTop: 2 }}>{ti + 1}</Text>
                        <Text style={{ flex: 1, fontFamily: 'Inter_500Medium', fontSize: 14, lineHeight: 20, color: INK }}>{t}</Text>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            ))}
          </View>
        </>
      )}

      {/* Chapter index */}
      <Modal visible={indexOpen} transparent animationType="fade" onRequestClose={() => setIndexOpen(false)}>
        <Pressable onPress={() => setIndexOpen(false)} style={{ flex: 1, backgroundColor: '#2A232066', justifyContent: 'flex-end' }}>
          <Pressable onPress={() => {}} style={{ backgroundColor: '#FFFFFF', borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingHorizontal: 24, paddingTop: 22, paddingBottom: 40, gap: 4 }}>
            <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 18, color: INK, marginBottom: 8 }}>Jump to</Text>
            {chapters.map((c, i) => (
              <Pressable
                key={c.key}
                onPress={() => { setIndexOpen(false); onJump(offsets.current[c.key] ?? 0); }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 14 }}>
                <Text style={{ fontFamily: 'Inter_700Bold', fontSize: 13, color: ORANGE }}>{String(i + 1).padStart(2, '0')}</Text>
                <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 16, color: INK }}>{c.title}</Text>
              </Pressable>
            ))}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}
