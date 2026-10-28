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
          <button className="btn primary" disabled={busy}>{busy ? <><Dots />Connecting</> : 'Connect'}</button>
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

export function Dots({ label }: { label?: string }) {
  return (
    <span className="dots" role={label ? 'status' : undefined} aria-label={label}>
      <i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" />
    </span>
  );
}

// ---------------------------------------------------------------------------
// Saving model: every change shows on screen immediately, then goes into one
// queue that sends it to the sheet in order. When the queue empties, the board
// quietly re-reads the sheet, which also undoes any change the sheet refused.

type SyncState = { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; message: string };

export type RoadmapActions = {
  updateFeature: (id: string, patch: Partial<Pick<Feature, 'title' | 'description' | 'status' | 'tag' | 'priority'>>) => void;
  addPerson: (featureId: string, name: string, email: string) => void;
  removePerson: (featureId: string, personId: string) => void;
  createFeature: (fields: Record<string, unknown>) => Promise<string>;
  deleteFeature: (id: string) => Promise<void>;
};

const LOADING_LINES = [
  'Talking to your Google Sheet…',
  'Fetching the latest roadmap…',
  'Lining up the lanes…',
  'Counting the people who asked…',
  'Almost there…',
];

function LoadingLine() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((n) => (n + 1) % LOADING_LINES.length), 1400);
    return () => clearInterval(t);
  }, []);
  return <p key={i} className="loading-line muted" role="status">{LOADING_LINES[i]}</p>;
}

function SkeletonBoard() {
  return (
    <div className="lanes" aria-hidden="true">
      {STATUSES.map((status, li) => (
        <section key={status} className="lane">
          <h2 className="lane-head"><span>{status}</span></h2>
          {Array.from({ length: li % 2 === 0 ? 2 : 1 }, (_, k) => (
            <div key={k} className="ghost-card" style={{ animationDelay: `${li * 0.12 + k * 0.1}s` }} />
          ))}
        </section>
      ))}
    </div>
  );
}

function SyncBadge({ state }: { state: SyncState | undefined }) {
  if (!state) return null;
  if (state.kind === 'saving') return <span className="sync-badge saving"><Dots />Saving to sheet</span>;
  if (state.kind === 'saved') return <span className="sync-badge saved">✓ Saved</span>;
  return <span className="sync-badge failed" title={state.message}>Couldn’t save · {state.message}</span>;
}

// ---------------------------------------------------------------------------
// Dragging cards between lanes. Pointer events cover mouse, trackpad and touch.
// A press only becomes a drag after the pointer moves a few pixels (mouse) or
// is held briefly (touch, so ordinary scrolling still works); otherwise it
// stays a click and opens the card.

type DragState = { id: string; from: Status; x: number; y: number; dx: number; dy: number; w: number; over: Status | null };

function laneAt(x: number, y: number): Status | null {
  const el = document.elementFromPoint(x, y)?.closest('[data-lane]');
  return (el?.getAttribute('data-lane') as Status | null) ?? null;
}

function useLaneDrag(onDrop: (id: string, to: Status) => void, lanesRef: React.RefObject<HTMLDivElement>) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const suppressClick = useRef(false);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  const cleanup = useRef<() => void>(() => {});

  useEffect(() => () => cleanup.current(), []);

  function onPointerDown(e: React.PointerEvent<HTMLElement>, f: Feature) {
    if (e.button !== 0 || !e.isPrimary) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const press = {
      x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY,
      dx: e.clientX - rect.left, dy: e.clientY - rect.top, w: rect.width,
      touch: e.pointerType === 'touch', started: false,
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let raf = 0;

    const begin = () => {
      press.started = true;
      document.body.classList.add('is-dragging');
      setDrag({ id: f.id, from: f.status, x: press.x, y: press.y, dx: press.dx, dy: press.dy, w: press.w, over: laneAt(press.x, press.y) });
      // Scroll the page (and the lane row, when it scrolls sideways) near the edges.
      const tick = () => {
        const edge = 60, speed = 14;
        if (press.y < edge) window.scrollBy(0, -speed);
        else if (press.y > window.innerHeight - edge) window.scrollBy(0, speed);
        const row = lanesRef.current;
        if (row && row.scrollWidth > row.clientWidth) {
          const r = row.getBoundingClientRect();
          if (press.x < r.left + edge) row.scrollLeft -= speed;
          else if (press.x > r.right - edge) row.scrollLeft += speed;
        }
        setDrag((d) => (d ? { ...d, over: laneAt(press.x, press.y) } : d));
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    };

    const finish = (drop: boolean) => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key);
      document.removeEventListener('touchmove', blockScroll);
      document.body.classList.remove('is-dragging');
      if (press.started) {
        // The browser fires a click right after the drop; don't let it open the card.
        suppressClick.current = true;
        setTimeout(() => { suppressClick.current = false; }, 0);
        const to = laneAt(press.x, press.y);
        if (drop && to && to !== f.status) onDropRef.current(f.id, to);
      }
      setDrag(null);
      cleanup.current = () => {};
    };

    const move = (ev: PointerEvent) => {
      press.x = ev.clientX;
      press.y = ev.clientY;
      const dist = Math.hypot(ev.clientX - press.x0, ev.clientY - press.y0);
      if (!press.started) {
        if (press.touch) { if (dist > 8) finish(false); } // moved before the hold: it's a scroll
        else if (dist > 5) begin();
        return;
      }
      setDrag((d) => (d ? { ...d, x: press.x, y: press.y, over: laneAt(press.x, press.y) } : d));
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const key = (ev: KeyboardEvent) => { if (ev.key === 'Escape') finish(false); };
    const blockScroll = (ev: TouchEvent) => { if (press.started) ev.preventDefault(); };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key);
    if (press.touch) {
      document.addEventListener('touchmove', blockScroll, { passive: false });
      timer = setTimeout(begin, 280);
    }
    cleanup.current = () => finish(false);
  }

  return { drag, onPointerDown, suppressClick };
}

function Board({ conn, onEditConnection }: { conn: Connection | null; onEditConnection: () => void }) {
  const [data, setData] = useState<RoadmapData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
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

  // --- the save queue ------------------------------------------------------
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const pendingTotal = useRef(0);
  const pendingByFeature = useRef(new Map<string, number>());
  const version = useRef(0); // bumps on every on-screen change
  const realIds = useRef(new Map<string, string>()); // temporary person id → id in the sheet
  const hadFailure = useRef(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [sync, setSync] = useState<Record<string, SyncState>>({});
  useUnsavedWarning(pendingCount > 0);

  const setSyncFor = useCallback((id: string, state: SyncState | null) => {
    setSync((prev) => {
      const next = { ...prev };
      if (state) next[id] = state; else delete next[id];
      return next;
    });
  }, []);

  const clearLater = useCallback((id: string, kind: SyncState['kind'], ms: number) => {
    setTimeout(() => setSync((prev) => {
      if (prev[id]?.kind !== kind) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    }), ms);
  }, []);

  const load = useCallback(async (mode: 'first' | 'refresh' | 'quiet') => {
    if (mode === 'refresh') setRefreshing(true);
    const startedAt = version.current;
    try {
      const fresh = await callRoadmap<RoadmapData>(conn, 'list');
      // Don't overwrite changes made on screen while this was loading.
      if (version.current === startedAt && pendingTotal.current === 0) {
        setData(fresh);
        realIds.current.clear();
      }
      setError(null);
    } catch (e) {
      if (mode === 'quiet') {
        if (hadFailure.current) setError('Some changes couldn’t be saved, and the sheet couldn’t be re-read. Click Refresh to see what’s saved.');
      } else {
        setError((e as Error).message);
      }
    }
    hadFailure.current = false;
    if (mode === 'refresh') setRefreshing(false);
  }, [conn]);

  useEffect(() => { load('first'); }, [load]);

  // Runs `remote` after everything already queued, and tracks it per request.
  const runQueued = useCallback(<T,>(featureId: string, remote: () => Promise<T>): Promise<T> => {
    pendingTotal.current += 1;
    pendingByFeature.current.set(featureId, (pendingByFeature.current.get(featureId) ?? 0) + 1);
    setPendingCount(pendingTotal.current);
    setSyncFor(featureId, { kind: 'saving' });

    const result = queue.current.then(remote);
    queue.current = result.then(
      () => {
        const left = (pendingByFeature.current.get(featureId) ?? 1) - 1;
        pendingByFeature.current.set(featureId, left);
        if (left === 0) { setSyncFor(featureId, { kind: 'saved' }); clearLater(featureId, 'saved', 1600); }
      },
      (err: Error) => {
        const left = (pendingByFeature.current.get(featureId) ?? 1) - 1;
        pendingByFeature.current.set(featureId, left);
        hadFailure.current = true;
        setSyncFor(featureId, { kind: 'error', message: `${err.message} The board now shows what’s in the sheet.` });
        clearLater(featureId, 'error', 7000);
      },
    ).finally(() => {
      pendingTotal.current -= 1;
      setPendingCount(pendingTotal.current);
      if (pendingTotal.current === 0) load('quiet');
    });
    return result;
  }, [clearLater, load, setSyncFor]);

  const patchFeatures = useCallback((fn: (features: Feature[]) => Feature[]) => {
    version.current += 1;
    setData((d) => (d ? { ...d, features: fn(d.features) } : d));
  }, []);

  const actions: RoadmapActions = {
    updateFeature: (id, patch) => {
      const now = new Date().toISOString();
      patchFeatures((fs) => fs.map((f) => (f.id === id ? { ...f, ...patch, ...(patch.status ? { raw_status: patch.status } : {}), updated_at: now } : f)));
      runQueued(id, () => callRoadmap(conn, 'update_feature', { id, ...patch })).catch(() => {});
    },
    addPerson: (featureId, name, email) => {
      const tempId = `tmp-${Math.random().toString(36).slice(2, 10)}`;
      patchFeatures((fs) => fs.map((f) => (f.id === featureId
        ? { ...f, people: [...f.people, { id: tempId, name, email, added_at: new Date().toISOString() }] }
        : f)));
      runQueued(featureId, async () => {
        const { id } = await callRoadmap<{ id: string }>(conn, 'add_person', { feature_id: featureId, name, email });
        realIds.current.set(tempId, id);
      }).catch(() => {});
    },
    removePerson: (featureId, personId) => {
      patchFeatures((fs) => fs.map((f) => (f.id === featureId ? { ...f, people: f.people.filter((p) => p.id !== personId) } : f)));
      // Looked up when it runs: by then an earlier queued add has its real id.
      runQueued(featureId, () => callRoadmap(conn, 'remove_person', { id: realIds.current.get(personId) ?? personId })).catch(() => {});
    },
    createFeature: async (fields) => {
      const { id } = await runQueued('__new', () => callRoadmap<{ id: string }>(conn, 'create_feature', fields));
      const now = new Date().toISOString();
      patchFeatures((fs) => [...fs, {
        id,
        title: String(fields.title ?? '').trim(),
        status: (fields.status as Status) ?? 'Feature requests',
        raw_status: String(fields.status ?? 'Feature requests'),
        tag: (fields.tag as Tag | '') ?? '',
        priority: (fields.priority as Priority | '') ?? '',
        description: String(fields.description ?? '').trim(),
        created_at: now,
        updated_at: now,
        people: [],
      }]);
      return id;
    },
    deleteFeature: async (id) => {
      await runQueued(id, () => callRoadmap(conn, 'delete_feature', { id }));
      patchFeatures((fs) => fs.filter((f) => f.id !== id));
    },
  };

  const lanesRef = useRef<HTMLDivElement>(null);
  const { drag, onPointerDown, suppressClick } = useLaneDrag(
    (id, to) => actions.updateFeature(id, { status: to }),
    lanesRef,
  );

  async function manualRefresh() {
    setRefreshing(true);
    await queue.current.catch(() => {}); // let queued saves land first
    await load('refresh');
  }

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
  const dragged = drag ? allFeatures.find((f) => f.id === drag.id) ?? null : null;
  const busyWithSheet = !data && !error ? true : refreshing || pendingCount > 0;

  // The feature was deleted in the sheet while its panel was open.
  useEffect(() => {
    if (open?.mode === 'edit' && data && !openFeature) setOpen(null);
  }, [open, data, openFeature]);

  return (
    <div className="stack-lg">
      <div className={`sheet-bar ${busyWithSheet ? 'on' : ''}`} aria-hidden="true"><i /></div>

      <div className="row between wrap">
        <div>
          <h1>Roadmap</h1>
          <p className="muted">
            Feature requests and who asked for them. Stored in your Google Sheet.
            {pendingCount > 0 && <span className="saving-note"> <Dots />Saving {pendingCount === 1 ? '1 change' : `${pendingCount} changes`}…</span>}
          </p>
        </div>
        <div className="actions">
          <button className="btn primary" onClick={() => setOpen({ mode: 'new' })} disabled={!data}>+ New request</button>
          <button className="btn ghost" onClick={manualRefresh} disabled={refreshing || !data}>
            {refreshing ? <><Dots />Refreshing</> : 'Refresh'}
          </button>
          {!MOCK && <button className="btn ghost" onClick={onEditConnection}>Sheet connection</button>}
        </div>
      </div>

      {error && (
        <Banner kind="error">
          {error}{' '}
          <button className="link-btn" onClick={() => (data ? manualRefresh() : load('first'))}>Try again</button>
        </Banner>
      )}

      {!data && !error && (
        <>
          <LoadingLine />
          <SkeletonBoard />
        </>
      )}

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
        <div className="lanes board-in" ref={lanesRef}>
          {STATUSES.map((status) => {
            const items = features.filter((f) => f.status === status).sort(byPriority);
            return (
              <section
                key={status}
                className={`lane ${drag && drag.over === status && drag.from !== status ? 'drop-over' : ''}`}
                aria-label={status}
                data-lane={status}
              >
                <h2 className="lane-head"><span>{status}</span><span className="muted">{items.length}</span></h2>
                {drag && drag.over === status && drag.from !== status && <div className="drop-slot" aria-hidden="true" />}
                {items.length === 0 && !(drag && drag.over === status) && <p className="lane-empty small muted">Nothing here yet</p>}
                {items.map((f) => (
                  <button
                    key={f.id}
                    className={`feature-card ${sync[f.id]?.kind === 'saving' ? 'is-saving' : ''} ${drag?.id === f.id ? 'is-lifted' : ''}`}
                    onPointerDown={(e) => onPointerDown(e, f)}
                    onClick={() => { if (!suppressClick.current) setOpen({ mode: 'edit', id: f.id }); }}
                    title="Click to open · drag to another lane to change its status"
                  >
                    <span className="feature-title">{f.title}</span>
                    <span className="feature-meta small muted">
                      <PriorityPill priority={f.priority} />
                      <TagPill tag={f.tag} />
                      {f.people.length} {f.people.length === 1 ? 'person' : 'people'}
                    </span>
                    {f.raw_status && f.raw_status !== f.status && (
                      <span className="feature-warn small">Sheet says “{f.raw_status}”</span>
                    )}
                    <SyncBadge state={sync[f.id]} />
                  </button>
                ))}
              </section>
            );
          })}
        </div>
      )}

      {drag && dragged && (
        <div className="drag-float" style={{ left: drag.x - drag.dx, top: drag.y - drag.dy, width: drag.w }} aria-hidden="true">
          <span className="feature-title">{dragged.title}</span>
          <span className="feature-meta small muted">
            <PriorityPill priority={dragged.priority} />
            <TagPill tag={dragged.tag} />
            {drag.over && drag.over !== drag.from ? `→ ${drag.over}` : 'Drop on another lane'}
          </span>
        </div>
      )}

      {open && (open.mode === 'new' || openFeature) && (
        <FeaturePanel
          key={open.mode === 'new' ? 'new' : open.id}
          feature={openFeature}
          sync={openFeature ? sync[openFeature.id] : undefined}
          actions={actions}
          scriptCurrent={scriptCurrent}
          defaultTag={filter === 'All' ? 'Product' : filter}
          defaultPriority={prio === 'Any' ? '' : prio}
          onClose={() => setOpen(null)}
          onCreated={(id) => setOpen({ mode: 'edit', id })}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function FeaturePanel({ feature, sync, actions, scriptCurrent, defaultTag, defaultPriority, onClose, onCreated }: {
  feature: Feature | null; // null = creating a new one
  sync: SyncState | undefined;
  actions: RoadmapActions;
  scriptCurrent: boolean;
  defaultTag: Tag;
  defaultPriority: Priority | '';
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const isNew = !feature;
  const [title, setTitle] = useState(feature?.title ?? '');
  const [description, setDescription] = useState(feature?.description ?? '');
  // Only used while creating; an existing request reads these straight from `feature`.
  const [newStatus, setNewStatus] = useState<Status>('Feature requests');
  const [newTag, setNewTag] = useState<Tag | ''>(defaultTag);
  const [newPriority, setNewPriority] = useState<Priority | ''>(defaultPriority);
  const [busy, setBusy] = useState<'create' | 'delete' | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  const status = feature ? feature.status : newStatus;
  const tag = feature ? feature.tag ?? '' : newTag;
  const priority = feature ? feature.priority ?? '' : newPriority;

  // Pick up fresh values after a re-read, unless you're mid-edit.
  const textDirty = !isNew && (title !== feature!.title || description !== feature!.description);
  useEffect(() => {
    if (!feature || textDirty) return;
    setTitle(feature.title);
    setDescription(feature.description);
  }, [feature?.title, feature?.description]);

  const dirty = isNew ? !!(title.trim() || description.trim()) : textDirty;
  useUnsavedWarning(dirty);

  useEffect(() => { if (isNew) titleRef.current?.focus(); }, [isNew]);

  function close() {
    if (busy) return;
    if (dirty && !confirm('Discard your unsaved changes?')) return;
    onClose();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  async function create() {
    if (!title.trim()) return setMessage('Give the feature a title.');
    setBusy('create');
    setMessage(null);
    try {
      const id = await actions.createFeature({
        title, status: newStatus, description,
        ...(scriptCurrent ? { tag: newTag, priority: newPriority } : {}),
      });
      onCreated(id);
    } catch (e) {
      setMessage((e as Error).message);
      setBusy(null);
    }
  }

  function saveText() {
    if (!title.trim()) return setMessage('The title can’t be empty.');
    setMessage(null);
    actions.updateFeature(feature!.id, { title: title.trim(), description: description.trim() });
  }

  function changeStatus(next: Status) {
    if (isNew) return setNewStatus(next);
    if (next !== feature!.status) actions.updateFeature(feature!.id, { status: next });
  }

  function changeTag(next: Tag) {
    if (isNew) return setNewTag(next);
    if (next !== tag) actions.updateFeature(feature!.id, { tag: next });
  }

  // Clicking the selected priority again clears it.
  function changePriority(picked: Priority) {
    const next: Priority | '' = picked === priority ? '' : picked;
    if (isNew) return setNewPriority(next);
    actions.updateFeature(feature!.id, { priority: next });
  }

  async function remove() {
    if (!confirm(`Delete “${feature!.title}” and its list of people? This removes them from the sheet.`)) return;
    setBusy('delete');
    setMessage(null);
    try {
      await actions.deleteFeature(feature!.id);
      onClose();
    } catch (e) {
      setMessage((e as Error).message);
      setBusy(null);
    }
  }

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
          <button className="btn ghost small icon" onClick={close} aria-label="Close" disabled={!!busy}>✕</button>
        </div>

        {!isNew && <div className="panel-sync"><SyncBadge state={sync} /></div>}

        <div className="row wrap">
          <label className="field">
            <span>Status</span>
            <select value={status} onChange={(e) => changeStatus(e.target.value as Status)}>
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
              <button className="btn primary" onClick={create} disabled={!!busy}>
                {busy === 'create' ? <><Dots />Creating</> : 'Create request'}
              </button>
              <button className="btn ghost" onClick={close} disabled={!!busy}>Cancel</button>
            </>
          ) : (
            <>
              <button className="btn primary" onClick={saveText} disabled={!textDirty}>Save</button>
              <button className="btn ghost" onClick={() => { setTitle(feature!.title); setDescription(feature!.description); }} disabled={!textDirty}>Discard</button>
            </>
          )}
        </div>
        {message && <Banner kind="error">{message}</Banner>}

        {!isNew && <People feature={feature!} actions={actions} />}

        {!isNew && (
          <div className="actions modal-foot">
            <button className="btn ghost danger small" onClick={remove} disabled={!!busy}>
              {busy === 'delete' ? <><Dots />Deleting</> : 'Delete request'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function People({ feature, actions }: { feature: Feature; actions: RoadmapActions }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);

  function add(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim(), em = email.trim().toLowerCase();
    if (!n && !em) return setError('Add a name or an email.');
    if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return setError('That email looks incomplete.');
    if (em && feature.people.some((p) => p.email.toLowerCase() === em)) return setError(`${em} is already on this request.`);
    setError(null);
    actions.addPerson(feature.id, n, em);
    setName('');
    setEmail('');
  }

  function removePerson(id: string, label: string) {
    if (!confirm(`Remove ${label} from this request?`)) return;
    actions.removePerson(feature.id, id);
  }

  return (
    <div className="people">
      <h2 className="eyebrow">People who asked ({feature.people.length})</h2>
      {feature.people.length === 0 && <p className="small muted">Add the first person who asked for this.</p>}
      {feature.people.map((p) => (
        <div key={p.id} className={`person-row ${p.id.startsWith('tmp-') ? 'is-new' : ''}`}>
          <div className="person-text">
            {p.name ? <span>{p.name}</span> : <span className="muted">No name</span>}
            {p.email ? <span className="muted"> · {p.email}</span> : <span className="faint"> · no email</span>}
          </div>
          <button
            className="btn ghost small icon"
            onClick={() => removePerson(p.id, p.name || p.email)}
            aria-label={`Remove ${p.name || p.email}`}
          >
            ✕
          </button>
        </div>
      ))}
      <form className="add-person" onSubmit={add} noValidate>
        <input value={name} onChange={(e) => { setName(e.target.value); setError(null); }} placeholder="Name" maxLength={120} aria-label="Name" />
        <input value={email} onChange={(e) => { setEmail(e.target.value); setError(null); }} placeholder="name@example.com" type="email" maxLength={200} aria-label="Email" />
        <div className="actions">
          <button className="btn">Add person</button>
        </div>
      </form>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
