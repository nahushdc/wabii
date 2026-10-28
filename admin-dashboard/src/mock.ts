// Sample data for ?mock mode (local dev only). Lets the screens be built and
// checked without deployed functions or a signed-in admin.
import type { NotificationMessage, PromptRow, PromptVersion, Zone } from './api';
import type { Feature, Priority, RoadmapData, Status, Tag } from './roadmap-api';

const prompts: PromptRow[] = [
  {
    key: 'weekly_digest',
    label: 'Weekly digest',
    description: 'Writes the weekly reflection from the week\'s entries.',
    placeholders: [{ name: 'entries', description: 'The journal entries, formatted "Entry N (date): text"' }],
    default_template: 'Write a warm weekly reflection based on these entries.\n\n{{entries}}',
    template: 'Write a warm, specific weekly reflection. Quote one line they wrote.\n\n{{entries}}',
    is_customised: true,
    updated_at: new Date(Date.now() - 2 * 86400000).toISOString(),
    note: 'Ask it to quote the user',
  },
  {
    key: 'search_summary',
    label: 'Search summary',
    description: 'Summarises the entries matched by a journal search. The app expects the SHORT:/DETAILED: format.',
    placeholders: [
      { name: 'query', description: 'What the user searched for' },
      { name: 'entries', description: 'The matched entries' },
    ],
    default_template: 'Someone searched their own journal for: "{{query}}"\n\nSHORT: ...\nDETAILED: ...\n\n{{entries}}',
    template: 'Someone searched their own journal for: "{{query}}"\n\nSHORT: ...\nDETAILED: ...\n\n{{entries}}',
    is_customised: false,
    updated_at: null,
    note: null,
  },
  {
    key: 'chat_system',
    label: 'Entry chat — system prompt',
    description: 'The companion that talks with someone about an entry they already wrote.',
    placeholders: [],
    default_template: 'You are a warm, curious reflective companion inside Wabii.',
    template: 'You are a warm, curious reflective companion inside Wabii.',
    is_customised: false,
    updated_at: null,
    note: null,
  },
];

const history: Record<string, PromptVersion[]> = {
  weekly_digest: [
    { id: 2, template: prompts[0].template, note: 'Ask it to quote the user', created_at: prompts[0].updated_at! },
    { id: 1, template: 'Write a short weekly reflection.\n\n{{entries}}', note: null, created_at: new Date(Date.now() - 9 * 86400000).toISOString() },
  ],
};

const ORIGINAL_ZONES: Zone[] = [
  { key: 'morning', label: 'Morning', start_hour: 5, title: "Good Morning! 🌅", bodies: [
    "Time for your morning journaling session. How are you feeling today?",
    "A fresh page is waiting. What do you want to carry into today?",
    "Before the day gets loud, take a quiet minute for your thoughts.",
    "How are you waking up today? Let it out on the page.",
    "Set your intention, or just ramble. Either way, start here.",
  ] },
  { key: 'afternoon', label: 'Afternoon', start_hour: 12, title: "Afternoon Check-in 🌤️", bodies: [
    "How's your day going? Take a moment to reflect and journal.",
    "Pause for a breath. What has today been like so far?",
    "Halfway through the day. A few words can reset the rest of it.",
    "Something on your mind? Give it a home here.",
    "Take two minutes for yourself before the day carries on.",
  ] },
  { key: 'evening', label: 'Evening', start_hour: 17, title: "Evening Reflection 🌙", bodies: [
    "End your day with gratitude and reflection. What are you thankful for?",
    "How did today actually feel? Let it settle onto the page.",
    "Wind down by looking back. What is worth remembering?",
    "Put the day down gently. What do you want to let go of?",
    "One good thing, one hard thing. Write them both before bed.",
  ] },
];

const messages: NotificationMessage[] = [
  { key: 'weekly_digest_ready', label: 'Weekly reflection is ready', description: 'Sent when someone\'s weekly reflection has been written.', title: 'Your weekly reflection is ready 🌿', body: 'A look back at your week, and the pursuits you explored.', default_title: 'Your weekly reflection is ready 🌿', default_body: 'A look back at your week, and the pursuits you explored.', is_default: true, updated_at: null },
  { key: 'monthly_digest_ready', label: 'Monthly reflection is ready', description: 'Sent when someone\'s monthly reflection has been written.', title: 'Your monthly reflection is ready 🌙', body: 'A look back at your month, and the pursuits you explored.', default_title: 'Your monthly reflection is ready 🌙', default_body: 'A look back at your month, and the pursuits you explored.', is_default: true, updated_at: null },
];

// Starts as the text every account gets today.
let zones: Zone[] = ORIGINAL_ZONES.map((z) => ({ ...z, bodies: [...z.bodies] }));
let daysAhead = 14;

function days(n: number) {
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.now() - (n - 1 - i) * 86400000);
    const minutes = Math.round((8 + 6 * Math.sin(i / 3) + i * 0.4) * 100) / 100;
    return { day: d.toISOString().slice(0, 10), requests: Math.round(minutes / 1.6), minutes, cost: Math.round(minutes * 0.0077 * 10000) / 10000 };
  });
}

const wait = () => new Promise((r) => setTimeout(r, 250));

export async function mockCall(fn: string, body: Record<string, unknown>): Promise<unknown> {
  await wait();
  const key = String(body.key ?? '');
  switch (`${fn}:${body.action ?? ''}`) {
    case 'admin-prompts:list':
      return prompts;
    case 'admin-prompts:history':
      return history[key] ?? [];
    case 'admin-prompts:save': {
      const p = prompts.find((x) => x.key === key)!;
      const t = String(body.template);
      const missing = p.placeholders.filter((ph) => !t.includes(`{{${ph.name}}}`));
      if (missing.length && body.force !== true) {
        const { ApiError } = await import('./api');
        throw new ApiError(409, `Missing placeholders: ${missing.map((m) => `{{${m.name}}}`).join(', ')}`);
      }
      Object.assign(p, { template: t, is_customised: true, updated_at: new Date().toISOString(), note: body.note || null });
      (history[key] ??= []).unshift({ id: Date.now(), template: t, note: (body.note as string) || null, created_at: p.updated_at! });
      return { ok: true };
    }
    case 'admin-prompts:reset': {
      const p = prompts.find((x) => x.key === key)!;
      Object.assign(p, { template: p.default_template, is_customised: false, updated_at: null, note: null });
      (history[key] ??= []).unshift({ id: Date.now(), template: null, note: 'Reset to default', created_at: new Date().toISOString() });
      return { ok: true };
    }
    case 'admin-notifications:list':
      return {
        zones: [...zones].sort((a, b) => a.start_hour - b.start_hour),
        zones_are_default: JSON.stringify([...zones].sort((a, b) => a.start_hour - b.start_hour)) === JSON.stringify(ORIGINAL_ZONES),
        settings: { days_ahead: daysAhead },
        messages: messages.map((m) => ({ ...m, is_default: m.title === m.default_title && m.body === m.default_body })),
      };
    case 'admin-notifications:save_message': {
      const m = messages.find((x) => x.key === key)!;
      Object.assign(m, { title: String(body.title), body: String(body.body), updated_at: new Date().toISOString() });
      return { ok: true };
    }
    case 'admin-notifications:reset_message': {
      const m = messages.find((x) => x.key === key)!;
      Object.assign(m, { title: m.default_title, body: m.default_body, updated_at: new Date().toISOString() });
      return { ok: true };
    }
    case 'admin-notifications:restore_reminder_defaults':
      zones = ORIGINAL_ZONES.map((z) => ({ ...z, bodies: [...z.bodies] }));
      return { ok: true };
    case 'admin-notifications:save_zone': {
      const z = { key, label: String(body.label), start_hour: Number(body.start_hour), title: String(body.title), bodies: body.bodies as string[] };
      zones = [...zones.filter((x) => x.key !== key), z];
      return { ok: true };
    }
    case 'admin-notifications:delete_zone':
      zones = zones.filter((x) => x.key !== key);
      return { ok: true };
    case 'admin-notifications:save_setting':
      daysAhead = Number(body.value);
      return { ok: true };
    case 'admin-deepgram:':
      return { project_id: 'demo', project_name: 'Wabii', balances: [{ id: 'b1', amount: 182.4, units: 'usd' }], total_usd: 182.4 };
    case 'admin-deepgram:usage': {
      // ?mock&empty shows the no-usage state.
      const per_day = days(Number(body.days ?? 30)).map((d) => new URLSearchParams(location.search).has('empty') ? { ...d, minutes: 0, requests: 0, cost: 0 } : d);
      const totals = per_day.reduce((t, d) => ({ minutes: t.minutes + d.minutes, requests: t.requests + d.requests, cost: t.cost + d.cost }), { minutes: 0, requests: 0, cost: 0 });
      return { project_name: 'Wabii', per_day, totals, cost_error: null };
    }
    default:
      throw new Error(`No sample data for ${fn} ${String(body.action ?? '')}`);
  }
}

// --- Roadmap (stands in for the Google Sheet script) -----------------------

const ROADMAP_STATUSES: Status[] = ['Feature requests', 'Under review', 'Planned', 'In progress', 'Launched'];
const ROADMAP_TAGS: Tag[] = ['Product', 'Marketing', 'Company Ops'];
const ROADMAP_PRIORITIES: Priority[] = ['P0', 'P1', 'P2'];
let mockId = 100;
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
const roadmap: Feature[] = [
  { id: 'f1', title: 'Export entries as PDF', priority: 'P1', status: 'Feature requests', raw_status: 'Feature requests', tag: 'Product', description: 'Let people download a date range of entries as a PDF, to keep or share with a therapist.', created_at: daysAgo(20), updated_at: daysAgo(2),
    people: [{ id: 'p1', name: 'Priya S.', email: 'priya@example.com', added_at: daysAgo(20) }, { id: 'p2', name: 'Arjun', email: '', added_at: daysAgo(5) }] },
  { id: 'f2', title: 'Dark mode', priority: 'P2', status: 'Feature requests', raw_status: 'someday', tag: '', description: '', created_at: daysAgo(15), updated_at: daysAgo(15),
    people: [{ id: 'p3', name: '', email: 'dan@example.com', added_at: daysAgo(15) }] },
  { id: 'f3', title: 'Journal from photos', priority: '', status: 'Under review', raw_status: 'Under review', tag: 'Product', description: 'Pick a photo and start an entry about it.', created_at: daysAgo(12), updated_at: daysAgo(3), people: [] },
  { id: 'f4', title: 'Hindi voice journaling', priority: 'P0', status: 'Planned', raw_status: 'Planned', tag: 'Product', description: 'Speak in Hindi, or mix Hindi and English, and get an accurate transcript.\n\nAsked for most by people in India.', created_at: daysAgo(30), updated_at: daysAgo(1),
    people: [{ id: 'p4', name: 'Meera', email: 'meera@example.com', added_at: daysAgo(30) }, { id: 'p5', name: 'Rahul K.', email: 'rahul@example.com', added_at: daysAgo(10) }, { id: 'p6', name: 'Sana', email: '', added_at: daysAgo(4) }] },
  { id: 'f5', title: 'Proactive reminders', priority: 'P0', status: 'In progress', raw_status: 'In progress', tag: 'Product', description: 'A follow-up nudge if no entry was written after a reminder.', created_at: daysAgo(40), updated_at: daysAgo(6),
    people: [{ id: 'p7', name: 'Leo', email: 'leo@example.com', added_at: daysAgo(40) }] },
  { id: 'f6', title: 'Referral invite page', priority: 'P1', status: 'Planned', raw_status: 'Planned', tag: 'Marketing', description: 'A shareable page with an invite code.', created_at: daysAgo(8), updated_at: daysAgo(8),
    people: [{ id: 'p8', name: 'Nisha', email: 'nisha@example.com', added_at: daysAgo(8) }] },
  { id: 'f7', title: 'Bookkeeping setup', priority: 'P2', status: 'In progress', raw_status: 'In progress', tag: 'Company Ops', description: 'Pick an accountant and move receipts out of email.', created_at: daysAgo(6), updated_at: daysAgo(2), people: [] },
];

function roadmapError(message: string): never {
  throw new Error(message);
}

// ?mock&slow makes every sheet call take ~2s (like the real Google script).
// ?mock&failsave makes changes to existing requests fail, to test undo.
const roadmapParams = new URLSearchParams(location.search);

export async function mockRoadmap(action: string, body: Record<string, unknown>): Promise<unknown> {
  await new Promise((r) => setTimeout(r, roadmapParams.has('slow') ? 1600 + Math.random() * 800 : 250));
  if (roadmapParams.has('failsave') && (action === 'update_feature' || action === 'add_person' || action === 'remove_person')) {
    roadmapError('The sheet is busy right now.');
  }
  const now = new Date().toISOString();
  const find = (id: unknown) => roadmap.find((f) => f.id === id) ?? roadmapError('That feature is no longer in the sheet. Refresh the page.');
  switch (action) {
    case 'list':
      // ?mock&oldscript pretends the sheet's script predates tags.
      if (new URLSearchParams(location.search).has('oldscript')) return structuredClone({ statuses: ROADMAP_STATUSES, features: roadmap.map(({ tag: _t, priority: _p, ...f }) => f) });
      return structuredClone({ statuses: ROADMAP_STATUSES, tags: ROADMAP_TAGS, priorities: ROADMAP_PRIORITIES, features: roadmap } satisfies RoadmapData);
    case 'create_feature': {
      const title = String(body.title ?? '').trim();
      if (!title) roadmapError('Give the feature a title.');
      const status = ROADMAP_STATUSES.includes(body.status as Status) ? body.status as Status : 'Feature requests';
      const id = `f${++mockId}`;
      const tag = ROADMAP_TAGS.includes(body.tag as Tag) ? body.tag as Tag : '';
      const priority = ROADMAP_PRIORITIES.includes(body.priority as Priority) ? body.priority as Priority : '';
      roadmap.push({ id, title, status, raw_status: status, tag, priority, description: String(body.description ?? '').trim(), created_at: now, updated_at: now, people: [] });
      return { id };
    }
    case 'update_feature': {
      const f = find(body.id);
      if (body.title !== undefined) {
        if (!String(body.title).trim()) roadmapError('The title can’t be empty.');
        f.title = String(body.title).trim();
      }
      if (body.status !== undefined) { f.status = body.status as Status; f.raw_status = f.status; }
      if (body.description !== undefined) f.description = String(body.description).trim();
      if (body.tag !== undefined) {
        if (body.tag !== '' && !ROADMAP_TAGS.includes(body.tag as Tag)) roadmapError('Unknown tag.');
        f.tag = body.tag as Tag | '';
      }
      if (body.priority !== undefined) {
        if (body.priority !== '' && !ROADMAP_PRIORITIES.includes(body.priority as Priority)) roadmapError('Unknown priority.');
        f.priority = body.priority as Priority | '';
      }
      f.updated_at = now;
      return { id: f.id };
    }
    case 'delete_feature': {
      const i = roadmap.findIndex((f) => f.id === body.id);
      if (i >= 0) roadmap.splice(i, 1);
      return { id: body.id };
    }
    case 'add_person': {
      const f = find(body.feature_id);
      const name = String(body.name ?? '').trim();
      const email = String(body.email ?? '').trim().toLowerCase();
      if (!name && !email) roadmapError('Add a name or an email.');
      if (email && f.people.some((p) => p.email === email)) roadmapError(`${email} is already on this feature.`);
      const id = `p${++mockId}`;
      f.people.push({ id, name, email, added_at: now });
      f.updated_at = now;
      return { id };
    }
    case 'remove_person':
      for (const f of roadmap) f.people = f.people.filter((p) => p.id !== body.id);
      return { id: body.id };
    default:
      roadmapError('Unknown action.');
  }
}
