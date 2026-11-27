import { supabase } from '@/lib/supabase';
import { pickForTagName } from '@/lib/emotions';
import type { DigestInsights } from '@/components/digest-insights';

// What the monthly reflection screen shows. A new reflection carries a
// `report` written by the AI (stored inside `insights`); an older one has only
// the prose and the pattern lists, so `buildReport` fills what it can from
// those and leaves the rest out.

export type LifeAreaMood = 'Heavy' | 'Mixed' | 'Light';

export type MonthlyReport = {
  mood: { word: string; caption: string; score: number | null } | null;
  pullQuote: string;
  weighed: string;
  felt: string;
  lifeAreas: { area: string; mood: LifeAreaMood; insight: string }[];
  landed: { headline: string; closing: string } | null;
  winsMissing: boolean;
  winsNote: string;
  feelingNotes: Record<string, string>; // lower-case feeling name -> sentence
  patterns: { title: string; body: string; months: number; isNew: boolean }[];
  newItems: { category: string; text: string }[];
  pursuits: { name: string; insights: string[] }[];
};

type RawReport = Partial<{
  mood: { word: string; caption: string; score: number } | null;
  pull_quote: string;
  weighed: string;
  felt: string;
  life_areas: { area: string; mood: LifeAreaMood; insight: string }[];
  landed: { headline: string; closing: string } | null;
  wins_missing: boolean;
  wins_note: string;
  feelings: { name: string; description: string }[];
  patterns: { pattern: string; title: string; body: string }[];
  new_items: { category: string; text: string }[];
  pursuits: { name: string; insights: string[] }[];
}>;

export type InsightsWithReport = (DigestInsights & { report?: RawReport }) | null;

type Section = { title: string | null; paragraphs: string[] };

function section(sections: Section[], word: string): Section | undefined {
  return sections.find(s => s.title?.toLowerCase().includes(word));
}

function stripMarks(text: string): string {
  return text.replace(/\*\*/g, '').replace(/^[•-]\s*/, '').trim();
}

// The first sentence or two of a paragraph, kept short enough to stand as a quote.
function leadSentences(text: string, max = 220): string {
  const plain = stripMarks(text);
  const sentences = plain.match(/[^.!?]+[.!?]+(\s|$)/g) ?? [plain];
  let out = '';
  for (const sentence of sentences) {
    if ((out + sentence).length > max && out) break;
    out += sentence;
  }
  return (out || plain).trim().slice(0, max + 80);
}

export function buildReport(insights: InsightsWithReport, sections: Section[]): MonthlyReport {
  const raw: RawReport = insights?.report ?? {};

  const inMonth = section(sections, 'month in view');
  const patternsSection = section(sections, 'pattern');
  const pursuitsSection = section(sections, 'pursuit');

  const aiPatterns = raw.patterns ?? [];
  const countFor = (text: string) => {
    const found = [...(insights?.attention_patterns ?? []), ...(insights?.repeating_patterns ?? [])].find(p => p.pattern === text);
    return found?.count ?? 1;
  };

  let patterns: MonthlyReport['patterns'] = [];
  if (aiPatterns.length) {
    patterns = aiPatterns.map(p => ({ title: p.title, body: p.body, months: countFor(p.pattern), isNew: !!insights?.new_patterns?.includes(p.pattern) }));
  } else if (insights) {
    const repeating = [...insights.attention_patterns, ...insights.repeating_patterns.filter(r => !insights.attention_patterns.some(a => a.pattern === r.pattern))];
    patterns = [
      ...repeating.map(p => ({ title: p.pattern, body: '', months: p.count, isNew: false })),
      ...insights.new_patterns.map(p => ({ title: p, body: '', months: 1, isNew: true })),
    ];
  }
  if (patterns.length === 0 && patternsSection) {
    patterns = patternsSection.paragraphs.map(p => ({ title: stripMarks(p), body: '', months: 1, isNew: false }));
  }

  const newItems = raw.new_items?.length
    ? raw.new_items
    : (insights?.new_patterns ?? []).map(text => ({ category: 'New', text }));

  const feelingNotes: Record<string, string> = {};
  for (const f of raw.feelings ?? []) feelingNotes[f.name.toLowerCase()] = f.description;

  const fallbackMood = insights?.moods?.length ? insights.moods.slice(0, 2).join(', ') : '';
  const mood = raw.mood?.word
    ? { word: raw.mood.word, caption: raw.mood.caption, score: raw.mood.score }
    : fallbackMood
      ? { word: fallbackMood.charAt(0).toUpperCase() + fallbackMood.slice(1), caption: '', score: null }
      : null;

  return {
    mood,
    pullQuote: raw.pull_quote || (inMonth?.paragraphs[0] ? leadSentences(inMonth.paragraphs[0]) : ''),
    weighed: raw.weighed ?? '',
    felt: raw.felt ?? '',
    lifeAreas: raw.life_areas ?? [],
    landed: raw.landed ?? null,
    winsMissing: raw.wins_missing === true,
    winsNote: raw.wins_note ?? '',
    feelingNotes,
    patterns,
    newItems,
    pursuits: raw.pursuits?.length
      ? raw.pursuits
      : pursuitsSection
        ? [{ name: '', insights: pursuitsSection.paragraphs.map(stripMarks) }]
        : [],
  };
}

// ---------- Numbers worked out from the person's real entries ----------

export type MonthStats = {
  entries: number;
  words: number;
  daysShowedUp: number;
  daysInMonth: number;
  // Monday-first rows of seven; null is a day outside the month, true is a day with an entry.
  weeks: (boolean | null)[][];
  headline: string;
  caption: string;
  appreciation: string;
};

function frequencyHeadline(days: number, daysInMonth: number): string {
  if (days === 0) return 'No entries';
  const perWeek = (days / daysInMonth) * 7;
  if (perWeek >= 6.5) return 'Every day';
  if (perWeek < 0.75) return 'Now and then';
  const low = Math.floor(perWeek);
  const high = Math.ceil(perWeek);
  if (low === 0 || low === high) return `${Math.max(1, Math.round(perWeek))} ${Math.round(perWeek) === 1 ? 'time' : 'times'} a week`;
  return `${low}–${high} times a week`;
}

export function computeMonthStats(monthStart: string, entries: { content: string; created_at: string }[]): MonthStats {
  const [year, month] = monthStart.split('-').map(Number);
  const daysInMonth = new Date(year, month, 0).getDate();
  const dayKey = (d: Date) => d.getDate();
  const active = new Set<number>();
  let words = 0;
  for (const e of entries) {
    const d = new Date(e.created_at);
    if (d.getFullYear() === year && d.getMonth() === month - 1) active.add(dayKey(d));
    words += (e.content.trim().match(/\S+/g) ?? []).length;
  }

  const lead = (new Date(year, month - 1, 1).getDay() + 6) % 7; // Monday = 0
  const cells: (boolean | null)[] = [...Array(lead).fill(null)];
  for (let day = 1; day <= daysInMonth; day++) cells.push(active.has(day));
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (boolean | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

  // A "week" for the caption is a full block of seven days from the 1st; the few days left over at the end don't count.
  let quietWeeks = 0;
  const blocks = Math.floor(daysInMonth / 7);
  for (let b = 0; b < blocks; b++) {
    let any = false;
    for (let day = b * 7 + 1; day <= Math.min(daysInMonth, b * 7 + 7); day++) if (active.has(day)) any = true;
    if (!any) quietWeeks++;
  }

  const days = active.size;
  return {
    entries: entries.length,
    words,
    daysShowedUp: days,
    daysInMonth,
    weeks,
    headline: frequencyHeadline(days, daysInMonth),
    caption: days === 0
      ? 'Nothing written this month.'
      : quietWeeks === 0
        ? 'Steady, all month long. No week went quiet.'
        : `${quietWeeks === 1 ? 'One week' : `${quietWeeks} weeks`} went quiet, and you came back. That counts.`,
    appreciation: days >= 12
      ? 'You made reflecting a habit this month. Be proud of that.'
      : 'Every time you showed up counts. Be kind to yourself about the rest.',
  };
}

export async function loadMonthEntries(monthStart: string): Promise<{ id: string; content: string; created_at: string }[]> {
  const [year, month] = monthStart.split('-').map(Number);
  const from = new Date(year, month - 1, 1).toISOString();
  const to = new Date(year, month, 1).toISOString();
  const { data, error } = await supabase
    .from('journal_entries')
    .select('id, content, created_at')
    .gte('created_at', from)
    .lt('created_at', to)
    .order('created_at', { ascending: true })
    .limit(2000);
  if (error) {
    console.warn('Month entries fetch failed:', error.message);
    return [];
  }
  return data ?? [];
}

// ---------- Feelings: how often each came up ----------

export type FeelingCount = { name: string; month: number; allTime: number; isNew: boolean; coreId: string | null };

export async function loadFeelingCounts(entryIds: string[]): Promise<FeelingCount[]> {
  if (entryIds.length === 0) return [];
  const { data: monthRows, error } = await supabase
    .from('entry_tags')
    .select('tag_id, tags(name, category)')
    .in('entry_id', entryIds);
  if (error || !monthRows) return [];

  const month = new Map<string, { name: string; count: number }>();
  for (const row of monthRows as any[]) {
    if (row.tags?.category !== 'emotion') continue;
    const cur = month.get(row.tag_id) ?? { name: row.tags.name as string, count: 0 };
    cur.count++;
    month.set(row.tag_id, cur);
  }
  const ids = [...month.keys()];
  if (ids.length === 0) return [];

  const { data: allRows } = await supabase.from('entry_tags').select('tag_id').in('tag_id', ids).limit(20000);
  const all = new Map<string, number>();
  for (const row of (allRows ?? []) as any[]) all.set(row.tag_id, (all.get(row.tag_id) ?? 0) + 1);

  return ids
    .map(id => {
      const m = month.get(id)!;
      const allTime = Math.max(all.get(id) ?? m.count, m.count);
      return { name: m.name, month: m.count, allTime, isNew: allTime === m.count, coreId: pickForTagName(m.name)?.coreId ?? null };
    })
    .sort((a, b) => b.month - a.month || b.allTime - a.allTime);
}
