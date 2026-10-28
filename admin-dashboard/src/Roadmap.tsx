import { useCallback, useEffect, useRef, useState } from 'react';
import { MOCK } from './api';
import {
  callRoadmap, checkScriptUrl, clearConnection, loadConnection, saveConnection,
  PRIORITIES, STATUSES, TAGS, type Connection, type Feature, type Priority, type RoadmapData, type Status, type Tag,
} from './roadmap-api';
import { Banner, formatWhen, useUnsavedWarning } from './ui';

export default function Roadmap() {
  const [conn, setConn] = useState<Connection | null>(() => (MOCK ? null : loadConnection()));
  const [editingConn, setEditingConn] = useState(false);

  if (!MOCK && (!conn || editingConn)) {
    return (
      <ConnectForm
        initial={conn}
        onConnected={(c) => { saveConnection(c); setConn(c); setEditingConn(false); }}
        onCancel={conn ? () => setEditingConn(false) : undefined}
        onDisconnect={conn ? () => { clearConnection(); setConn(null); setEditingConn(false); } : undefined}
      />
    );
  }
  return <Board conn={conn} onEditConnection={() => setEditingConn(true)} />;
}

// ---------------------------------------------------------------------------

function ConnectForm({ initial, onConnected, onCancel, onDisconnect }: {
  initial: Connection | null;
  onConnected: (c: Connection) => void;
  onCancel?: () => void;
  onDisconnect?: () => void;
}) {
  const [url, setUrl] = useState(initial?.url ?? '');
  const [key, setKey] = useState(initial?.key ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    const urlProblem = checkScriptUrl(url);
    if (urlProblem) return setError(urlProblem);
    if (!key.trim()) return setError('Paste the private key that setup() printed.');
    setBusy(true);
    setError(null);
    const c = { url: url.trim(), key: key.trim() };
    try {
      await callRoadmap<RoadmapData>(c, 'list'); // proves the URL and key both work
      onConnected(c);
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  }

  return (
    <div className="stack-lg narrow-page">
      <div>
        <h1>Connect the roadmap sheet</h1>
        <p className="muted">
          The roadmap lives in a Google Sheet. Paste the web app URL and private key from its Apps Script.
          The steps are in <code>admin-dashboard/README.md</code> under “Roadmap (Google Sheet)”.
        </p>
      </div>
      <form className="card stack" onSubmit={connect}>
        <label className="field">
          <span>Web app URL</span>
          <input value={url} onChange={(e) => { setUrl(e.target.value); setError(null); }} placeholder="https://script.google.com/macros/s/…/exec" />
        </label>
        <label className="field">
          <span>Private key</span>
          <input value={key} onChange={(e) => { setKey(e.target.value); setError(null); }} type="password" autoComplete="off" />
        </label>
        {error && <Banner kind="error">{error}</Banner>}
        <div className="actions">
          <button className="btn primary" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
          {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}
          {onDisconnect && <button type="button" className="btn ghost danger" onClick={onDisconnect}>Disconnect</button>}
        </div>
        <p className="small muted">Saved in this browser only. Nothing is sent anywhere except your own Google script.</p>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------

type Open = { mode: 'new' } | { mode: 'edit'; id: string } | null;
type Filter = 'All' | Tag;
type PriorityFilter = 'Any' | Priority;
const FILTER_KEY = 'wabii.roadmap.filter';
const PRIORITY_FILTER_KEY = 'wabii.roadmap.priority';
const PRIORITY_ORDER: Record<string, number> = { P0: 0, P1: 1, P2: 2, '': 3 };

function loadPriorityFilter(): PriorityFilter {
  try {
    const v = localStorage.getItem(PRIORITY_FILTER_KEY);
    return v && (PRIORITIES as readonly string[]).includes(v) ? (v as Priority) : 'Any';
  } catch {
    return 'Any';
  }
}

// P0 first, then P1, P2, no priority; within the same priority, most recently updated first.
function byPriority(a: Feature, b: Feature) {
  const p = PRIORITY_ORDER[a.priority ?? ''] - PRIORITY_ORDER[b.priority ?? ''];
  if (p) return p;
  return String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? ''));
}

function loadFilter(): Filter {
  try {
    const v = localStorage.getItem(FILTER_KEY);
    return v && (TAGS as readonly string[]).includes(v) ? (v as Tag) : 'All';
  } catch {
    return 'All';
  }
}

export function PriorityPill({ priority }: { priority: Priority | '' | undefined }) {
  if (!priority) return null;
  return <span className={`tag-pill prio-${priority.toLowerCase()}`} title={`Priority ${priority}`}>{priority}</span>;
}

export function TagPill({ tag }: { tag: Tag | '' | undefined }) {
  if (!tag) return null;
  return <span className={`tag-pill tag-${tag.replace(/\s+/g, '-').toLowerCase()}`}>{tag}</span>;
}

function Board({ conn, onEditConnection }: { conn: Connection | null; onEditConnection: () => void }) {
  const [data, setData] = useState<RoadmapData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<Open>(null);
  const [filter, setFilterState] = useState<Filter>(loadFilter);
  const setFilter = (f: Filter) => {
    setFilterState(f);
    try { localStorage.setItem(FILTER_KEY, f); } catch { /* remembered for this visit only */ }
  };
  const [prio, setPrioState] = useState<PriorityFilter>(loadPriorityFilter);
  const setPrio = (p: PriorityFilter) => {
    setPrioState(p);
    try { localStorage.setItem(PRIORITY_FILTER_KEY, p); } catch { /* remembered for this visit only */ }
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await callRoadmap<RoadmapData>(conn, 'list'));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
    setLoading(false);
  }, [conn]);

  useEffect(() => { load(); }, [load]);

  const allFeatures = data?.features ?? [];
  // An older sheet script doesn't save tags or priorities; the tab says so.
  const scriptCurrent = !!data?.tags && !!data?.priorities;
  // Untagged / unprioritised requests only show under All / Any, and the count
  // line says so, so a filter never hides them silently.
  const features = allFeatures
    .filter((f) => filter === 'All' || f.tag === filter)
    .filter((f) => prio === 'Any' || f.priority === prio);
  const filtering = filter !== 'All' || prio !== 'Any';
  const hiddenNote = [
    filter !== 'All' && allFeatures.some((f) => !f.tag) && 'untagged ones show under All',
    prio !== 'Any' && allFeatures.some((f) => !f.priority) && 'ones without a priority show under Any priority',
  ].filter(Boolean).join(' · ');
  const openFeature = open?.mode === 'edit' ? allFeatures.find((f) => f.id === open.id) ?? null : null;

  // The feature was deleted in the sheet while its panel was open.
  useEffect(() => {
    if (open?.mode === 'edit' && data && !openFeature) setOpen(null);
  }, [open, data, openFeature]);

  return (
    <div className="stack-lg">
      <div className="row between wrap">
        <div>
          <h1>Roadmap</h1>
          <p className="muted">Feature requests and who asked for them. Stored in your Google Sheet.</p>
        </div>
        <div className="actions">
          <button className="btn primary" onClick={() => setOpen({ mode: 'new' })} disabled={!data}>+ New request</button>
          <button className="btn ghost" onClick={load} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
          {!MOCK && <button className="btn ghost" onClick={onEditConnection}>Sheet connection</button>}
        </div>
      </div>

      {error && (
        <Banner kind="error">
          {error}{' '}
          <button className="link-btn" onClick={load}>Try again</button>
        </Banner>
      )}
      {!data && !error && <p className="muted">Loading the roadmap…</p>}

      {data && !scriptCurrent && (
        <Banner kind="warn">
          <strong>Your sheet’s script is an older version, so tags and priorities can’t be saved yet.</strong>
          <ol className="steps">
            <li>In your Google Sheet, open <strong>Extensions → Apps Script</strong>.</li>
            <li>Replace all the code with the new <code>Code.gs</code> and press Save.</li>
            <li>Pick <strong>setup</strong> next to ▷ Run and click Run.</li>
            <li><strong>Deploy → Manage deployments → ✎ → Version: New version → Deploy.</strong></li>
            <li>Click Refresh here.</li>
          </ol>
        </Banner>
      )}

      {data && (
        <div className="row wrap">
          <div className="seg" role="group" aria-label="Filter by tag">
            {(['All', ...TAGS] as Filter[]).map((f) => (
              <button key={f} className={filter === f ? 'on' : ''} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>
            ))}
          </div>
          <div className="seg" role="group" aria-label="Filter by priority">
            {(['Any', ...PRIORITIES] as PriorityFilter[]).map((p) => (
              <button key={p} className={prio === p ? 'on' : ''} aria-pressed={prio === p} onClick={() => setPrio(p)}>
                {p === 'Any' ? 'Any priority' : p}
              </button>
            ))}
          </div>
          {filtering && (
            <span className="small muted">
              {features.length} of {allFeatures.length} requests
              {hiddenNote && ` · ${hiddenNote}`}
            </span>
          )}
        </div>
      )}

      {data && (
        <div className="lanes">
          {STATUSES.map((status) => {
            const items = features.filter((f) => f.status === status).sort(byPriority);
            return (
              <section key={status} className="lane" aria-label={status}>
                <h2 className="lane-head"><span>{status}</span><span className="muted">{items.length}</span></h2>
                {items.length === 0 && <p className="lane-empty small muted">Nothing here yet</p>}
                {items.map((f) => (
                  <button key={f.id} className="feature-card" onClick={() => setOpen({ mode: 'edit', id: f.id })}>
                    <span className="feature-title">{f.title}</span>
                    <span className="feature-meta small muted">
                      <PriorityPill priority={f.priority} />
                      <TagPill tag={f.tag} />
                      {f.people.length} {f.people.length === 1 ? 'person' : 'people'}
                    </span>
                    {f.raw_status && f.raw_status !== f.status && (
                      <span className="feature-warn small">Sheet says “{f.raw_status}”</span>
                    )}
                  </button>
                ))}
              </section>
            );
          })}
        </div>
      )}

      {open && (open.mode === 'new' || openFeature) && (
        <FeaturePanel
          key={open.mode === 'new' ? 'new' : open.id}
          conn={conn}
          feature={openFeature}
          scriptCurrent={scriptCurrent}
          defaultTag={filter === 'All' ? 'Product' : filter}
          defaultPriority={prio === 'Any' ? '' : prio}
          onClose={() => setOpen(null)}
          onCreated={async (id) => { await load(); setOpen({ mode: 'edit', id }); }}
          onChanged={load}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function FeaturePanel({ conn, feature, scriptCurrent, defaultTag, defaultPriority, onClose, onCreated, onChanged }: {
  conn: Connection | null;
  feature: Feature | null; // null = creating a new one
  scriptCurrent: boolean;
  defaultTag: Tag;
  defaultPriority: Priority | '';
  onClose: () => void;
  onCreated: (id: string) => Promise<void>;
  onChanged: () => Promise<void>;
}) {
  const isNew = !feature;
  const [title, setTitle] = useState(feature?.title ?? '');
  const [status, setStatus] = useState<Status>(feature?.status ?? 'Feature requests');
  const [tag, setTag] = useState<Tag | ''>(feature ? feature.tag ?? '' : defaultTag);
  const [priority, setPriority] = useState<Priority | ''>(feature ? feature.priority ?? '' : defaultPriority);
  const [description, setDescription] = useState(feature?.description ?? '');
  const [busy, setBusy] = useState<string | null>(null); // which action is running
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  // Pick up fresh values after a refresh, unless you're mid-edit.
  const textDirty = !isNew && (title !== feature!.title || description !== feature!.description);
  useEffect(() => {
    if (!feature || textDirty) return;
    setTitle(feature.title);
    setDescription(feature.description);
    setStatus(feature.status);
    setTag(feature.tag ?? '');
    setPriority(feature.priority ?? '');
  }, [feature?.title, feature?.description, feature?.status, feature?.tag, feature?.priority]);

  const dirty = isNew ? !!(title.trim() || description.trim()) : textDirty;
  useUnsavedWarning(dirty);

  useEffect(() => { if (isNew) titleRef.current?.focus(); }, [isNew]);

  function close() {
    if (dirty && !confirm('Discard your unsaved changes?')) return;
    onClose();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  async function run(label: string, fn: () => Promise<void>, success?: string) {
    setBusy(label);
    setMessage(null);
    try {
      await fn();
      if (success) setMessage({ kind: 'ok', text: success });
    } catch (e) {
      setMessage({ kind: 'error', text: (e as Error).message });
    }
    setBusy(null);
  }

  const create = () => run('create', async () => {
    if (!title.trim()) throw new Error('Give the feature a title.');
    const { id } = await callRoadmap<{ id: string }>(conn, 'create_feature', { title, status, description, ...(scriptCurrent ? { tag, priority } : {}) });
    await onCreated(id);
  });

  const saveText = () => run('save', async () => {
    if (!title.trim()) throw new Error('The title can’t be empty.');
    await callRoadmap(conn, 'update_feature', { id: feature!.id, title, description });
    await onChanged();
  }, 'Saved.');

  const changeStatus = (next: Status) => {
    setStatus(next);
    if (isNew) return;
    run('status', async () => {
      await callRoadmap(conn, 'update_feature', { id: feature!.id, status: next });
      await onChanged();
    }, `Moved to ${next}.`);
  };

  const changeTag = (next: Tag) => {
    if (next === tag) return;
    setTag(next);
    if (isNew) return;
    run('tag', async () => {
      await callRoadmap(conn, 'update_feature', { id: feature!.id, tag: next });
      await onChanged();
    }, `Tagged ${next}.`);
  };

  // Clicking the selected priority again clears it.
  const changePriority = (picked: Priority) => {
    const next: Priority | '' = picked === priority ? '' : picked;
    setPriority(next);
    if (isNew) return;
    run('priority', async () => {
      await callRoadmap(conn, 'update_feature', { id: feature!.id, priority: next });
      await onChanged();
    }, next ? `Priority set to ${next}.` : 'Priority cleared.');
  };

  const remove = () => {
    if (!confirm(`Delete “${feature!.title}” and its list of people? This removes them from the sheet.`)) return;
    run('delete', async () => {
      await callRoadmap(conn, 'delete_feature', { id: feature!.id });
      onClose();
      await onChanged();
    });
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={isNew ? 'New feature request' : feature!.title}>
        <div className="modal-head">
          <input
            ref={titleRef}
            className="title-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Feature title"
            maxLength={120}
            aria-label="Title"
          />
          <button className="btn ghost small icon" onClick={close} aria-label="Close">✕</button>
        </div>

        <div className="row wrap">
          <label className="field">
            <span>Status</span>
            <select value={status} onChange={(e) => changeStatus(e.target.value as Status)} disabled={busy === 'status'}>
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          {!scriptCurrent && (
            <div className="field">
              <span>Priority and tag</span>
              <span className="small warn-text tag-missing">
                These turn on once your sheet’s script is updated: paste the new Code.gs, Save, run setup, then
                Deploy → Manage deployments → ✎ → New version → Deploy. Then click Refresh.
              </span>
            </div>
          )}
          {scriptCurrent && (
            <div className="field">
              <span>Priority</span>
              <div className="seg" role="radiogroup" aria-label="Priority">
                {PRIORITIES.map((p) => (
                  <button
                    key={p}
                    type="button"
                    role="radio"
                    aria-checked={priority === p}
                    className={priority === p ? 'on' : ''}
                    onClick={() => changePriority(p)}
                    disabled={busy === 'priority'}
                    title={priority === p ? 'Click again to clear' : undefined}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          )}
          {scriptCurrent && (
            <div className="field">
              <span>Tag</span>
              <div className="seg" role="radiogroup" aria-label="Tag">
                {TAGS.map((t) => (
                  <button
                    key={t}
                    type="button"
                    role="radio"
                    aria-checked={tag === t}
                    className={tag === t ? 'on' : ''}
                    onClick={() => changeTag(t)}
                    disabled={busy === 'tag'}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
          )}
          {!isNew && feature!.updated_at && <span className="small muted push-down">Updated {formatWhen(feature!.updated_at)}</span>}
        </div>

        <label className="field">
          <span>Description</span>
          <textarea
            className="description-input"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What it is, why people want it, notes from conversations…"
            maxLength={5000}
            rows={6}
          />
        </label>

        <div className="actions">
          {isNew ? (
            <>
              <button className="btn primary" onClick={create} disabled={!!busy}>{busy === 'create' ? 'Creating…' : 'Create request'}</button>
              <button className="btn ghost" onClick={close}>Cancel</button>
            </>
          ) : (
            <>
              <button className="btn primary" onClick={saveText} disabled={!!busy || !textDirty}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
              <button className="btn ghost" onClick={() => { setTitle(feature!.title); setDescription(feature!.description); }} disabled={!!busy || !textDirty}>Discard</button>
            </>
          )}
        </div>
        {message && <Banner kind={message.kind}>{message.text}</Banner>}

        {!isNew && <People conn={conn} feature={feature!} onChanged={onChanged} />}

        {!isNew && (
          <div className="actions modal-foot">
            <button className="btn ghost danger small" onClick={remove} disabled={!!busy}>{busy === 'delete' ? 'Deleting…' : 'Delete request'}</button>
          </div>
        )}
      </div>
    </div>
  );
}

function People({ conn, feature, onChanged }: { conn: Connection | null; feature: Feature; onChanged: () => Promise<void> }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim(), em = email.trim();
    if (!n && !em) return setError('Add a name or an email.');
    if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return setError('That email looks incomplete.');
    if (em && feature.people.some((p) => p.email.toLowerCase() === em.toLowerCase())) return setError(`${em} is already on this request.`);
    setBusy('add');
    setError(null);
    try {
      await callRoadmap(conn, 'add_person', { feature_id: feature.id, name: n, email: em });
      setName('');
      setEmail('');
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(null);
  }

  async function removePerson(id: string, label: string) {
    if (!confirm(`Remove ${label} from this request?`)) return;
    setBusy(id);
    setError(null);
    try {
      await callRoadmap(conn, 'remove_person', { id });
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(null);
  }

  return (
    <div className="people">
      <h2 className="eyebrow">People who asked ({feature.people.length})</h2>
      {feature.people.length === 0 && <p className="small muted">Add the first person who asked for this.</p>}
      {feature.people.map((p) => (
        <div key={p.id} className="person-row">
          <div className="person-text">
            {p.name ? <span>{p.name}</span> : <span className="muted">No name</span>}
            {p.email ? <span className="muted"> · {p.email}</span> : <span className="faint"> · no email</span>}
          </div>
          <button
            className="btn ghost small icon"
            onClick={() => removePerson(p.id, p.name || p.email)}
            disabled={busy === p.id}
            aria-label={`Remove ${p.name || p.email}`}
          >
            {busy === p.id ? '…' : '✕'}
          </button>
        </div>
      ))}
      <form className="add-person" onSubmit={add} noValidate>
        <input value={name} onChange={(e) => { setName(e.target.value); setError(null); }} placeholder="Name" maxLength={120} aria-label="Name" />
        <input value={email} onChange={(e) => { setEmail(e.target.value); setError(null); }} placeholder="name@example.com" type="email" maxLength={200} aria-label="Email" />
        <div className="actions">
          <button className="btn" disabled={busy === 'add'}>{busy === 'add' ? 'Adding…' : 'Add person'}</button>
        </div>
      </form>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
