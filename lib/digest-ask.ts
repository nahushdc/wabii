import { supabase } from '@/lib/supabase';
import { isOnline } from '@/lib/connectivity';

export type AskTurn = { role: 'user' | 'assistant'; content: string };

export type AskResult =
  | { ok: true; reply: string }
  | { ok: false; kind: 'offline' | 'limit' | 'error' };

// Asks a question about one monthly reflection. The conversation lives on the
// phone; the recent turns go along with each question so follow-ups make sense.
export async function askAboutDigest(args: {
  digestId: string;
  question: string;
  quote?: string | null;
  history: AskTurn[];
}): Promise<AskResult> {
  // Skip the server when there's no connection: an expired sign-in would
  // otherwise stall the request for about 25 seconds before failing.
  if (!(await isOnline())) return { ok: false, kind: 'offline' };

  const { data, error } = await supabase.functions.invoke('digest-ask', {
    body: {
      digest_id: args.digestId,
      question: args.question,
      quote: args.quote ?? undefined,
      history: args.history,
    },
  });

  if (error) {
    const status = (error as { context?: { status?: number } }).context?.status;
    if (status === 429) return { ok: false, kind: 'limit' };
    return { ok: false, kind: (await isOnline(true)) ? 'error' : 'offline' };
  }
  const reply = typeof data?.reply === 'string' ? data.reply.trim() : '';
  return reply ? { ok: true, reply } : { ok: false, kind: 'error' };
}
