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

// A short plain-language meaning for each word, shown when it is selected on the wheel. Keyed by the word's label.
const MEANINGS: Record<string, string> = {
  'hopeful': 'Expecting that things can turn out well.',
  'inspired': 'Lifted by an idea or by someone, and moved to act.',
  'encouraged': 'Feeling that you can keep going.',
  'proud': 'Pleased with something you did or who you are.',
  'self-assured': 'Quietly sure of yourself and your abilities.',
  'courageous': 'Willing to face something hard despite the fear.',
  'energised': 'Full of life and ready to go.',
  'eager': 'Keen and looking forward to what is next.',
  'motivated': 'Driven to get something done.',
  'delighted': 'Very pleased, a burst of happiness.',
  'amused': 'Entertained; something struck you as funny.',
  'carefree': 'Light, with nothing weighing on you.',
  'affectionate': 'Fond, with warmth towards someone.',
  'tender': 'Soft and gentle, wanting to care for someone.',
  'warm': 'A glow of kindness and closeness.',
  'thankful': 'Glad for what someone did or what you have.',
  'appreciative': 'Seeing the value in someone or something.',
  'blessed': 'Feeling lucky and fortunate.',
  'supported': 'Knowing others are there for you.',
  'understood': 'Feeling that someone truly gets you.',
  'trusting': 'Feeling safe enough to rely on someone.',
  'nostalgic': 'A bittersweet fondness for the past.',
  'yearning': 'A deep wish for something you do not have.',
  'missing someone': 'Feeling the gap left by someone who is not here.',
  'relaxed': 'Loose and unhurried, with no tension.',
  'content': 'Satisfied with how things are right now.',
  'at ease': 'Comfortable and free of worry.',
  'steady': 'Even and stable, not easily shaken.',
  'centred': 'Balanced and connected to yourself.',
  'clear': 'Calm in the mind, seeing things plainly.',
  'lighter': 'A weight has eased off you.',
  'released': 'Let go of something you were holding in.',
  'settled': 'Things have fallen into place.',
  'valued': 'Feeling that you matter to others.',
  'respected': 'Treated as someone worth listening to.',
  'included': 'Feeling part of the group.',
  'isolated': 'Cut off from other people.',
  'abandoned': 'Left behind by someone you counted on.',
  'left out': 'Not invited in; on the edge of the group.',
  'wounded': 'Deeply hurt by what was said or done.',
  'betrayed': 'Let down by someone you trusted.',
  'rejected': 'Pushed away or not wanted.',
  'let down': 'Hopes were not met, often by someone else.',
  'discouraged': 'Losing the belief that you can succeed.',
  'deflated': 'The energy has gone out of you.',
  'heartbroken': 'Crushed by a painful loss or ending.',
  'empty': 'Hollow, as if there is nothing inside.',
  'mourning': 'Grieving something or someone you have lost.',
  'drained': 'Worn out, with little left to give.',
  'numb': 'Unable to feel much of anything.',
  'bored': 'Restless because nothing holds your interest.',
  'embarrassed': 'Awkward and exposed after something public.',
  'guilty': 'Feeling you did something wrong.',
  'regretful': 'Wishing you had done things differently.',
  'nervous': 'Jittery before something that matters.',
  'worried': 'Your mind keeps turning over what might go wrong.',
  'on edge': 'Tense and easily startled.',
  'stressed': 'Under strain, with too much asked of you.',
  'pressured': 'Feeling pushed to deliver or decide.',
  'swamped': 'Buried under more than you can handle.',
  'inadequate': 'Feeling you fall short.',
  'self-doubting': 'Unsure whether you can trust your own judgment.',
  'not enough': 'Feeling you are never quite good enough.',
  'scared': 'Frightened by something that feels threatening.',
  'terrified': 'Intense fear that is hard to shake.',
  'panicked': 'Sudden fear that takes over your thinking.',
  'confused': 'Unable to make sense of what is happening.',
  'lost': 'No clear sense of where you are heading.',
  'hesitant': 'Holding back, unsure whether to go ahead.',
  'exposed': 'Feeling seen in a way that is uncomfortable.',
  'powerless': 'Feeling you cannot change what is happening.',
  'timid': 'Shy and careful, afraid to step forward.',
  'irritated': 'Bothered by something small that keeps nagging.',
  'annoyed': 'Mildly angry at something or someone.',
  'impatient': 'Frustrated at having to wait.',
  'bitter': 'Sourness that lingers after being wronged.',
  'envious': 'Wanting what someone else has.',
  'jealous': 'Afraid of losing something to someone else.',
  'insulted': 'Hurt and angered by a slight.',
  'dismissed': 'Brushed off as if you did not matter.',
  'undervalued': 'Your effort is not being recognised.',
  'enraged': 'Anger that feels too big to hold.',
  'hostile': 'Ready to lash out or push back.',
  'livid': 'Furious, with the anger written all over you.',
};

// The short meaning of a picked word, or an empty string if there is none.
export function meaningFor(pick: EmotionPick): string {
  return MEANINGS[wordLabel(pick).toLowerCase()] ?? '';
}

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
