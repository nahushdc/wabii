import "@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from 'npm:@supabase/supabase-js';
import AnthropicClient from 'npm:@anthropic-ai/sdk';
import { Anthropic } from 'npm:@posthog/ai/anthropic';
import { PostHog } from 'npm:posthog-node';
import { getPrompt } from '../_shared/prompts.ts';

// Answers a question about one monthly reflection, optionally about a passage
// the person selected. Nothing is stored: the app keeps the conversation on
// the phone and sends the recent turns back with each question.

const posthogProjectToken = Deno.env.get('POSTHOG_PROJECT_TOKEN');
const posthogHost = Deno.env.get('POSTHOG_HOST');
const posthog = posthogProjectToken && posthogHost
  ? new PostHog(posthogProjectToken, {
      host: posthogHost,
      privacyMode: true,
      flushAt: 1,
      flushInterval: 0,
      enableExceptionAutocapture: true,
    })
  : undefined;

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
);

const anthropic = posthog
  ? new Anthropic({ apiKey: Deno.env.get('ANTHROPIC_API_KEY')!, posthog })
  : new AnthropicClient({ apiKey: Deno.env.get('ANTHROPIC_API_KEY')! });

const MAX_QUESTION = 1000;
const MAX_QUOTE = 1500;
const MAX_HISTORY = 8;          // recent messages kept as context
const MAX_TURNS = 12;           // questions allowed in one conversation
const ENTRY_CHARS = 2000;       // per entry
const ENTRIES_BUDGET = 80000;   // all entries together

// Same lightweight guardrail as the entry chat: explicit self-harm language
// gets a fixed, resource-bearing reply instead of the model.
const CRISIS_PATTERNS = [
  /\bkill(ing)? myself\b/i,
  /\bsuicid(e|al)\b/i,
  /\bend(ing)? my life\b/i,
  /\bwant(ed)? to die\b/i,
  /\bdon'?t want to (be alive|live|exist)\b/i,
  /\bhurt(ing)? myself\b/i,
  /\bself[- ]harm(ing)?\b/i,
  /\bno reason to live\b/i,
  /\bbetter off (dead|without me)\b/i,
];

const CRISIS_RESPONSE = `I'm really glad you told me this, and I want to take it seriously. I'm an AI companion, not a crisis counselor, and what you're describing deserves support from someone who can really be there for you right now.

If you're in the US, you can call or text 988 (Suicide & Crisis Lifeline) anytime — it's free and confidential. If you're outside the US, please look up your local crisis line, or reach out to a trusted person or emergency services if you're in immediate danger.

I'm here if you want to keep writing or talking, but please don't carry this alone.`;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

type Turn = { role: 'user' | 'assistant'; content: string };

function cleanHistory(value: unknown): Turn[] {
  if (!Array.isArray(value)) return [];
  const turns: Turn[] = value
    .filter((m): m is Turn => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim().length > 0)
    .map(m => ({ role: m.role, content: m.content.slice(0, 4000) }))
    .slice(-MAX_HISTORY);
  // The model needs the conversation to start with the person and alternate.
  while (turns.length && turns[0].role !== 'user') turns.shift();
  const alternating: Turn[] = [];
  for (const t of turns) {
    if (alternating.length && alternating[alternating.length - 1].role === t.role) continue;
    alternating.push(t);
  }
  // The new question follows, so the last stored turn must be the assistant's.
  if (alternating.length && alternating[alternating.length - 1].role === 'user') alternating.pop();
  return alternating;
}

function insightsText(insights: any): string {
  if (!insights) return 'Nothing recorded.';
  const lines: string[] = [];
  if (insights.moods?.length) lines.push(`Moods: ${insights.moods.join(', ')}`);
  for (const p of insights.new_patterns ?? []) lines.push(`New this month: ${p}`);
  for (const p of insights.repeating_patterns ?? []) lines.push(`Still showing up (${p.count} periods in a row): ${p.pattern}`);
  for (const p of insights.attention_patterns ?? []) lines.push(`Worth noticing (${p.count} periods in a row): ${p.pattern}`);
  return lines.length ? lines.join('\n') : 'Nothing recorded.';
}

Deno.serve(async (req) => {
  try {
    const userClient = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization')! } } }
    );
    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) return json({ error: 'Unauthorized' }, 401);

    const body = await req.json().catch(() => ({}));
    const digestId = body?.digest_id;
    const question = typeof body?.question === 'string' ? body.question.trim() : '';
    const quote = typeof body?.quote === 'string' ? body.quote.trim() : '';
    if (!digestId) return json({ error: 'digest_id required' }, 400);
    if (!question) return json({ error: 'question required' }, 400);
    if (question.length > MAX_QUESTION || quote.length > MAX_QUOTE) return json({ error: 'too long' }, 400);

    const history = cleanHistory(body?.history);
    if (history.filter(t => t.role === 'user').length >= MAX_TURNS) {
      return json({ error: 'conversation_limit' }, 429);
    }

    if (CRISIS_PATTERNS.some(p => p.test(question))) {
      return json({ reply: CRISIS_RESPONSE });
    }

    // Only the person's own reflection.
    const { data: digest, error: digestErr } = await supabase
      .from('monthly_digests')
      .select('content, month_start, insights')
      .eq('id', digestId)
      .eq('user_id', user.id)
      .single();
    if (digestErr || !digest) return json({ error: 'reflection not found' }, 404);

    const monthStart = new Date(`${digest.month_start}T00:00:00.000Z`);
    const nextMonthStart = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 1));
    const { data: entries } = await supabase
      .from('journal_entries')
      .select('content, created_at')
      .eq('user_id', user.id)
      .gte('created_at', monthStart.toISOString())
      .lt('created_at', nextMonthStart.toISOString())
      .order('created_at', { ascending: true });

    let used = 0;
    const entryBlocks: string[] = [];
    for (const e of entries ?? []) {
      const date = new Date(e.created_at).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
      const block = `Entry (${date}):\n${String(e.content).slice(0, ENTRY_CHARS)}`;
      if (used + block.length > ENTRIES_BUDGET) break;
      used += block.length;
      entryBlocks.push(block);
    }

    const system = await getPrompt(supabase, 'digest_ask_system', {
      reflection: digest.content,
      insights: insightsText(digest.insights),
      entries: entryBlocks.join('\n\n---\n\n') || 'No entries.',
    });

    const userContent = quote
      ? `I'm asking about this passage from the reflection:\n"${quote}"\n\n${question}`
      : question;

    const completion = await anthropic.messages.create({
      model: 'claude-sonnet-4-5',
      max_tokens: 500,
      system,
      messages: [...history, { role: 'user', content: userContent }],
      ...(posthog ? {
        posthogDistinctId: user.id,
        posthogTraceId: crypto.randomUUID(),
        posthogProperties: { $ai_session_id: `digest-ask-${digestId}` },
      } : {}),
    });

    const reply = completion.content[0].type === 'text' ? completion.content[0].text.trim() : '';
    if (!reply) return json({ error: 'empty reply' }, 502);
    return json({ reply });
  } catch (err) {
    return json({ error: err.message }, 500);
  } finally {
    await posthog?.flush();
  }
});
