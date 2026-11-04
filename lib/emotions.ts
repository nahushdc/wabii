// The emotion wheel's feelings: a core feeling, the kinds of it, and specific
// words for each kind. Ids are stable and are what gets stored with a tag
// (`core` and `mid` on the tags table), so a label can be reworded later
// without breaking anything already saved. The tag name itself is the word.

export type EmotionWord = { id: string; label: string };
export type EmotionMid = { id: string; label: string; words: [EmotionWord, EmotionWord, EmotionWord] };
export type EmotionCore = { id: string; label: string; color: string; mids: EmotionMid[] };

function words(...labels: [string, string, string]): [EmotionWord, EmotionWord, EmotionWord] {
  return labels.map(label => ({ id: label.toLowerCase().replace(/[^a-z]+/g, '-'), label })) as [EmotionWord, EmotionWord, EmotionWord];
}
function mid(label: string, ...w: [string, string, string]): EmotionMid {
  return { id: label.toLowerCase(), label, words: words(...w) };
}

// Order here is the order round the wheel, clockwise.
export const EMOTION_CORES: EmotionCore[] = [
  { id: 'joy', label: 'Joy', color: '#F2C14E', mids: [
    mid('Optimistic', 'hopeful', 'inspired', 'encouraged'),
    mid('Confident', 'proud', 'self-assured', 'courageous'),
    mid('Excited', 'energised', 'eager', 'motivated'),
    mid('Playful', 'delighted', 'amused', 'carefree'),
  ] },
  { id: 'love', label: 'Love', color: '#F29BB0', mids: [
    mid('Loving', 'affectionate', 'tender', 'warm'),
    mid('Grateful', 'thankful', 'appreciative', 'blessed'),
    mid('Close', 'supported', 'understood', 'trusting'),
    mid('Longing', 'nostalgic', 'yearning', 'missing someone'),
  ] },
  { id: 'calm', label: 'Calm', color: '#7FC8A9', mids: [
    mid('Peaceful', 'relaxed', 'content', 'at ease'),
    mid('Grounded', 'steady', 'centred', 'clear'),
    mid('Relieved', 'lighter', 'released', 'settled'),
    mid('Accepted', 'valued', 'respected', 'included'),
  ] },
  { id: 'sad', label: 'Sad', color: '#8FA8E6', mids: [
    mid('Lonely', 'isolated', 'abandoned', 'left out'),
    mid('Hurt', 'wounded', 'betrayed', 'rejected'),
    mid('Disappointed', 'let down', 'discouraged', 'deflated'),
    mid('Grief', 'heartbroken', 'empty', 'mourning'),
    mid('Low', 'drained', 'numb', 'bored'),
    mid('Ashamed', 'embarrassed', 'guilty', 'regretful'),
  ] },
  { id: 'fear', label: 'Fear', color: '#B9A0E0', mids: [
    mid('Anxious', 'nervous', 'worried', 'on edge'),
    mid('Overwhelmed', 'stressed', 'pressured', 'swamped'),
    mid('Insecure', 'inadequate', 'self-doubting', 'not enough'),
    mid('Afraid', 'scared', 'terrified', 'panicked'),
    mid('Uncertain', 'confused', 'lost', 'hesitant'),
    mid('Vulnerable', 'exposed', 'powerless', 'timid'),
  ] },
  { id: 'angry', label: 'Angry', color: '#EE8F78', mids: [
    mid('Frustrated', 'irritated', 'annoyed', 'impatient'),
    mid('Resentful', 'bitter', 'envious', 'jealous'),
    mid('Disrespected', 'insulted', 'dismissed', 'undervalued'),
    mid('Furious', 'enraged', 'hostile', 'livid'),
  ] },
];

export const INK = '#1D1A2B';
export const WHEEL_BACKGROUND = '#FAF7F2';

// A word the person picked, with where it sits on the wheel.
export type EmotionPick = { coreId: string; midId: string; wordId: string };

export function wordLabel(pick: EmotionPick): string {
  const core = EMOTION_CORES.find(c => c.id === pick.coreId);
  const word = core?.mids.find(m => m.id === pick.midId)?.words.find(w => w.id === pick.wordId);
  return word?.label ?? pick.wordId;
}

// The tag name stored for a word: first letter capitalised, matching the
// emotion tags that already exist ("Content", "Anxious"), so the same feeling
// never becomes two tags.
export function tagNameFor(pick: EmotionPick): string {
  const label = wordLabel(pick);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

const BY_TAG_NAME = new Map<string, EmotionPick>();
for (const core of EMOTION_CORES) {
  for (const m of core.mids) {
    for (const w of m.words) {
      const key = w.label.toLowerCase();
      if (!BY_TAG_NAME.has(key)) BY_TAG_NAME.set(key, { coreId: core.id, midId: m.id, wordId: w.id });
    }
  }
}

// Which wheel word a saved tag is, if any (older tags like "Grateful" aren't).
export function pickForTagName(name: string): EmotionPick | null {
  return BY_TAG_NAME.get(name.trim().toLowerCase()) ?? null;
}

// How a pick is described to a screen reader: "stressed, Overwhelmed, Fear".
export function pickDescription(pick: EmotionPick): string {
  const core = EMOTION_CORES.find(c => c.id === pick.coreId);
  const m = core?.mids.find(x => x.id === pick.midId);
  return `${wordLabel(pick)}, ${m?.label ?? ''}, ${core?.label ?? ''}`;
}

// The core colour mixed with white. `whiteShare` is how much white (0 to 1).
export function tint(hex: string, whiteShare: number): string {
  const n = parseInt(hex.slice(1), 16);
  const mix = (channel: number) => Math.round(channel + (255 - channel) * whiteShare);
  const r = mix((n >> 16) & 255), g = mix((n >> 8) & 255), b = mix(n & 255);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}
