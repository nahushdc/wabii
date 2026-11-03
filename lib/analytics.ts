import { posthog } from './posthog';

// Feature-adoption events. These record THAT a feature was used, never what
// was written or said: no journal text, transcripts or tag names leave the
// phone. Everything is tied to the anonymous user id set in _layout.

// Voice journaling counts once a recording has run for at least this long.
export const VOICE_MIN_SECONDS = 5;

export type VoiceSurface = 'new_entry' | 'entry_edit' | 'chat';

export function trackVoiceJournaling(props: {
  surface: VoiceSurface;
  seconds: number;
  wordCount: number;
  ended: 'stopped' | 'interrupted' | 'connection_lost';
}) {
  if (props.seconds < VOICE_MIN_SECONDS) return;
  posthog?.capture('voice_journaling_used', {
    surface: props.surface,
    duration_seconds: Math.round(props.seconds),
    word_count: props.wordCount,
    ended: props.ended,
  });
}

type TagLike = { category: string };

// Sent when an entry is saved with tags it didn't have before. Only counts per
// kind of tag (life area, emotion, fear, custom), not the tags themselves.
export function trackEntryTagged(props: { surface: 'new_entry' | 'entry_edit'; added: TagLike[]; totalTags: number }) {
  if (props.added.length === 0) return;
  const byCategory: Record<string, number> = {};
  for (const t of props.added) byCategory[t.category] = (byCategory[t.category] ?? 0) + 1;
  posthog?.capture('entry_tagged', {
    surface: props.surface,
    tags_added: props.added.length,
    tag_count: props.totalTags,
    life_area_tags: byCategory.life_area ?? 0,
    emotion_tags: byCategory.emotion ?? 0,
    fear_tags: byCategory.fear ?? 0,
    custom_tags: byCategory.custom ?? 0,
  });
}

export function trackAppLock(enabled: boolean) {
  posthog?.capture(enabled ? 'app_lock_enabled' : 'app_lock_disabled');
}

// Sent each time a weekly or monthly reflection is opened and loaded.
// `first_view` is true the first time that particular reflection is seen.
export function trackReflectionViewed(props: { type: 'weekly' | 'monthly'; firstView: boolean }) {
  posthog?.capture('reflection_viewed', { reflection_type: props.type, first_view: props.firstView });
}
