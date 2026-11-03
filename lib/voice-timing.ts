// What the last dictation did, for the developer section on the Profile screen.
export type VoiceTiming = {
  listeningAfterMs?: number; // tap to the mic listening
  connectedAfterMs?: number; // tap to the first connection being open
  path?: 'relay' | 'direct';
  handOffs?: number;
  reconnects?: number;
};

let last: VoiceTiming = {};
const listeners = new Set<() => void>();

export function getVoiceTiming(): VoiceTiming {
  return last;
}

export function recordVoiceTiming(update: Partial<VoiceTiming>, reset = false) {
  last = reset ? { ...update } : { ...last, ...update };
  listeners.forEach(l => l());
}

export function onVoiceTiming(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
