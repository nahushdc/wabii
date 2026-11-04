import "@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from 'npm:@supabase/supabase-js';
import AnthropicClient from 'npm:@anthropic-ai/sdk';
import { Anthropic } from 'npm:@posthog/ai/anthropic';
import { PostHog } from 'npm:posthog-node';
import { getPrompt } from '../_shared/prompts.ts';

// Decides which next step to suggest first on the screen shown right after
// saving: a conversation (the entry shows pain or something unresolved) or a
// quick log of feelings. The text comes from the phone (the entry may not have
// reached the database yet) and nothing is stored here. Answers one word.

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

const MAX_CHARS = 6000;

// Entries with explicit self-harm language always suggest the conversation
// first (the chat has its own safeguard for this).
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

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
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
    const content = typeof body?.content === 'string' ? body.content.trim() : '';
    if (!content) return json({ error: 'content required' }, 400);

    if (CRISIS_PATTERNS.some(p => p.test(content))) return json({ deeper: true });

    const completion = await anthropic.messages.create({
      model: 'claude-haiku-4-5',
      max_tokens: 5,
      temperature: 0,
      messages: [{ role: 'user', content: await getPrompt(supabase, 'entry_depth', { entry: content.slice(0, MAX_CHARS) }) }],
      ...(posthog ? {
        posthogDistinctId: user.id,
        posthogTraceId: crypto.randomUUID(),
        posthogProperties: { $ai_session_id: `entry-check-${user.id}` },
      } : {}),
    });

    const answer = completion.content[0].type === 'text' ? completion.content[0].text.trim() : '';
    return json({ deeper: /^yes/i.test(answer) });
  } catch (err) {
    return json({ error: err.message }, 500);
  } finally {
    await posthog?.flush();
  }
});
