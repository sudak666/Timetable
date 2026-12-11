import { AuthClient } from '@supabase/auth-js';
import { PostgrestClient } from '@supabase/postgrest-js';
import type { RealtimeChannel, RealtimeClient } from '@supabase/realtime-js';
import type { TimetableRow } from './data/schedule';
import { alertCode, type AirAlert, type AlertLoc } from './features/alerts';
import { enqueue, isOp, isRetryableStatus, overlay, type Op } from './features/outbox';
import { levelOf, paperFor, parseSettings, xpOf, type Challenge, type Grade, type Homework, type Ledger, type Member, type Role } from './features/rewards';
import { set, state, store } from './state';
import { applyAccent, applyPaper } from './ui/theme';
import { toast } from './ui/toast';

const URL = 'https://vkwkyhjjjmcpmiakxohw.supabase.co';
/** Публічний (publishable) ключ — безпечний на клієнті; доступ до даних обмежує RLS. */
const KEY = 'sb_publishable_KV2ZYS0ELpHPO9cX10Z9Tw_veUObkM9';

const REF = new globalThis.URL(URL).hostname.split('.')[0]!;

/**
 * Модульний клієнт замість повного @supabase/supabase-js (58 → 30 КБ gzip):
 * лише auth + PostgREST; realtime довантажується окремим чанком після входу.
 * storageKey збігається з supabase-js — наявні сесії користувачів зберігаються.
 */
/** Відкрили посилання з листа «Забули пароль?» — запам'ятати до того, як AuthClient прибере адресу. */
const recovering = typeof location !== 'undefined' && /type=recovery/.test(location.hash);
let recoveryAsked = false;

const auth = new AuthClient({
  url: `${URL}/auth/v1`,
  headers: { apikey: KEY, Authorization: `Bearer ${KEY}` },
  storageKey: `sb-${REF}-auth-token`,
  persistSession: true,
  autoRefreshToken: true,
  detectSessionInUrl: true,
  flowType: 'implicit',
});

const authedFetch: typeof fetch = async (input, init) => {
  const { data } = await auth.getSession();
  const headers = new Headers(init?.headers);
  headers.set('apikey', KEY);
  headers.set('Authorization', `Bearer ${data.session?.access_token ?? KEY}`);
  return fetch(input, { ...init, headers });
};
const rest = new PostgrestClient(`${URL}/rest/v1`, { fetch: authedFetch });

export const sb = {
  auth,
  from: (table: string) => rest.from(table),
  rpc: (fn: string, args: Record<string, unknown>) => rest.rpc(fn, args),
};

let realtime: RealtimeClient | null = null;
async function getRealtime(): Promise<RealtimeClient> {
  if (!realtime) {
    const { RealtimeClient: RC } = await import('@supabase/realtime-js');
    realtime = new RC(`${URL.replace('https', 'wss')}/realtime/v1`, { params: { apikey: KEY } });
  }
  const { data } = await auth.getSession();
  if (data.session) realtime.setAuth(data.session.access_token);
  return realtime;
}

/** Людські повідомлення замість технічних помилок мережі/БД. */
export function errText(e: unknown): string {
  const m = e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e);
  if (!navigator.onLine || /Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Немає інтернету — спробуй ще раз, коли зʼявиться звʼязок';
  if (/JWT|expired|invalid claim/i.test(m)) return 'Сесія застаріла — увійди ще раз';
  if (/row-level security|permission denied|violates/i.test(m)) return 'Недостатньо прав для цієї дії';
  if (/duplicate key/i.test(m)) return 'Такий запис уже існує';
  return m;
}

let channel: RealtimeChannel | null = null;
let reloadTimer: ReturnType<typeof setTimeout> | undefined;

/** Сторінка PostgREST: сервер усе одно віддає не більше ~1000 рядків за запит. */
const PAGE = 1000;

/** Усі рядки запиту сторінками по [PAGE] (порядок має бути однозначним — з id наприкінці). */
async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<{ data: T[] | null; error: { message: string } | null }> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) return { data: null, error };
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return { data: out, error: null };
  }
}

export async function loadFamily(): Promise<void> {
  const fid = state.family?.id;
  if (!fid) return;
  const [f, m, g, l, c, h, t] = await Promise.all([
    sb.from('school_families').select('id,name,invite_code,rates,alert_uid').eq('id', fid).single(),
    sb.from('school_members').select('user_id,role,name,goal_title,goal_amount,avatar,theme,school_class').eq('family_id', fid),
    // Оцінки й журнал — усі, без обрізання: з них рахується баланс «до виплати».
    fetchAll((a, b) => sb.from('school_grades').select('id,child_id,subject,grade,date,status,amount,created_at').eq('family_id', fid).order('date', { ascending: false }).order('id').range(a, b)),
    fetchAll((a, b) => sb.from('school_ledger').select('id,child_id,kind,amount,note,date,created_at,src').eq('family_id', fid).order('date', { ascending: false }).order('id').range(a, b)),
    fetchAll((a, b) => sb.from('school_challenges').select('id,child_id,title,subject,min_grade,need,reward,start_date,end_date').eq('family_id', fid).order('id').range(a, b)),
    fetchAll((a, b) => sb.from('school_homework').select('id,child_id,subject,due,text,done,created_by').eq('family_id', fid).order('due').order('id').range(a, b)),
    sb.from('school_timetables').select('child_id,bells,week,holidays,activities,updated_at').eq('family_id', fid),
  ]);
  const firstErr = [f, m, g, l, c, h].find((r) => r.error)?.error;
  if (firstErr) throw firstErr;
  // Тривога не критична: не вдалося — лишаємо попередній стан (з позначкою «станом на»).
  const alertUid = (f.data?.alert_uid as number | null | undefined) ?? null;
  const air = alertUid === null ? null : await fetchAlert(alertUid).catch(() => (state.air?.uid === alertUid ? state.air : null));
  const snap: Snapshot = {
    family: f.data ? { id: f.data.id, name: f.data.name, invite_code: f.data.invite_code, alert_uid: alertUid } : state.family!,
    air,
    role: state.role!, rates: f.data?.rates,
    members: (m.data ?? []) as Member[], grades: (g.data ?? []) as Grade[], ledger: (l.data ?? []) as Ledger[],
    challenges: (c.data ?? []) as Challenge[], homework: (h.data ?? []) as Homework[],
    // Розклад не критичний: якщо запит не вдався, лишаємо попередній (або приклад).
    timetables: t.error ? state.timetables : ((t.data ?? []) as TimetableRow[]),
  };
  if (state.me) store.set(SNAP + state.me.id, JSON.stringify(snap));
  applySnapshot(snap, false);
  // Колір акценту — персональний; кешуємо, щоб наступне відкриття було без миготіння.
  const theme = state.members.find((x) => x.user_id === state.me?.id)?.theme || null;
  store.set('accent', theme);
  applyAccent(theme);
  const lv = state.role === 'parent' ? 99 : levelOf(xpOf(state.grades.filter((x) => x.child_id === state.me?.id && x.status === 'approved')));
  applyPaper(paperFor(store.get('paper'), lv));
}

/* ---------------- офлайн: знімок даних + черга змін ---------------- */
const SNAP = 'snap:', OUTBOX = 'outbox:';
interface Snapshot {
  family: { id: string; name: string; invite_code: string; alert_uid?: number | null }; role: Role; rates: unknown;
  air?: AirAlert | null;
  members: Member[]; grades: Grade[]; ledger: Ledger[]; challenges: Challenge[]; homework: Homework[];
  timetables?: TimetableRow[];
}
let server: Pick<Snapshot, 'grades' | 'homework'> = { grades: [], homework: [] };

const readQueue = (): Op[] => {
  if (!state.me) return [];
  try { const v: unknown = JSON.parse(store.get(OUTBOX + state.me.id) ?? '[]'); return Array.isArray(v) ? v.filter(isOp) : []; } catch { return []; }
};
const writeQueue = (q: Op[]) => { if (state.me) store.set(OUTBOX + state.me.id, q.length ? JSON.stringify(q) : null); };

function applySnapshot(x: Snapshot, stale: boolean): void {
  server = { grades: x.grades, homework: x.homework };
  const q = readQueue(), o = overlay(q, x.grades, x.homework);
  const { rates, streak, prices } = parseSettings(x.rates);
  set((s) => {
    s.family = x.family;
    s.role = x.role;
    s.rates = rates;
    s.streak = streak;
    s.prices = prices;
    s.members = x.members;
    s.grades = o.grades;
    s.ledger = x.ledger;
    s.challenges = x.challenges;
    s.homework = o.homework;
    s.timetables = Array.isArray(x.timetables) ? x.timetables : [];
    s.queued = q.length;
    s.stale = stale;
    s.air = x.air ?? null;
    const kids = s.members.filter((k) => k.role === 'child');
    if (s.role === 'child') s.kid = s.me!.id;
    else if (!kids.some((k) => k.user_id === s.kid)) s.kid = kids[0]?.user_id ?? null;
  });
}

/** Офлайн-старт: показуємо останні збережені дані цього користувача. */
function restoreSnapshot(u: { id: string; email?: string | undefined; user_metadata?: { full_name?: string } }): boolean {
  const userId = u.id;
  try {
    if (!state.me) set({ me: { id: u.id, email: u.email ?? '', fullName: u.user_metadata?.full_name ?? '' } });
    const x = JSON.parse(store.get(SNAP + userId) ?? 'null') as Snapshot | null;
    if (!x?.family?.id || !Array.isArray(x.grades)) return false;
    applySnapshot(x, true);
    set({ view: 'main' });
    return true;
  } catch { return false; }
}

const isNetErr = (e: unknown) => !navigator.onLine || /Failed to fetch|NetworkError|Load failed|fetch failed/i.test(errText(e) + String((e as { message?: unknown })?.message ?? ''));

/** Зміна, що переживає відсутність мережі: одразу видно в UI, на сервер іде при першій нагоді. */
export async function mutate(op: Op): Promise<void> {
  const q = enqueue(readQueue(), op);
  writeQueue(q);
  const o = overlay(q, server.grades, server.homework);
  set({ grades: o.grades, homework: o.homework, queued: q.length });
  await flush();
}

let flushing: Promise<void> | null = null;
export function flush(): Promise<void> {
  flushing ??= (async () => {
    let q = readQueue(), changed = false;
    while (q.length && navigator.onLine) {
      const op = q[0]!;
      const { error, status } = op.kind === 'insert'
        ? await sb.from(op.t).upsert({ ...op.row }, { onConflict: 'id', ignoreDuplicates: true })
        : await sb.from(op.t).update(op.patch).eq('id', op.id);
      // Збій сервера чи протермінований токен — не привід втратити зміну: лишаємо в черзі.
      if (error && (isNetErr(error) || isRetryableStatus(status))) break;
      if (error) toast('Зміну не збережено: ' + errText(error), 'err');
      q = q.slice(1);
      writeQueue(q);
      changed = true;
    }
    set({ queued: q.length });
    if (changed) await loadFamily().catch(() => undefined);
  })().finally(() => { flushing = null; });
  return flushing;
}
addEventListener('online', () => void flush());

const scheduleReload = () => {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => void loadFamily().catch(() => undefined), 250);
};

export async function enter(): Promise<void> {
  const { data: { user }, error: uErr } = await sb.auth.getUser();
  if (uErr && isNetErr(uErr)) throw uErr;
  if (!user) return set({ view: 'auth', me: null, family: null, role: null });
  const meta = user.user_metadata as { full_name?: string } | undefined;
  set({ me: { id: user.id, email: user.email ?? '', fullName: meta?.full_name ?? '' } });
  void reconcilePush();
  const { data: mem, error } = await sb.from('school_members').select('family_id,role').eq('user_id', user.id).order('family_id').limit(1);
  if (error) throw error;
  const row = mem?.[0];
  if (!row) return set({ view: 'join' });
  set({ family: { id: row.family_id as string, name: '', invite_code: '' }, role: row.role as Role });
  await loadFamily();
  set({ view: 'main' });
  if (state.role === 'parent') {
    const { data } = await sb.rpc('school_parent_code', { fid: row.family_id });
    set({ parentCode: (data as string | null) ?? '' });
  }
  const rt = await getRealtime();
  if (channel) await rt.removeChannel(channel);
  const fid = row.family_id as string;
  // Приватний канал: присутність бачать лише учасники сім'ї (RLS на realtime.messages, міграція 20261115).
  channel = rt.channel('fam-' + fid, { config: { private: true, presence: { key: user.id } } });
  const ch = channel;
  ch.on('presence', { event: 'sync' }, () => set({ present: Object.keys(ch.presenceState()) }));
  for (const t of ['school_grades', 'school_ledger', 'school_members', 'school_challenges', 'school_homework', 'school_timetables'])
    channel.on('postgres_changes', { event: '*', schema: 'public', table: t, filter: `family_id=eq.${fid}` }, scheduleReload);
  channel.on('postgres_changes', { event: '*', schema: 'public', table: 'school_families', filter: `id=eq.${fid}` }, scheduleReload);
  channel.subscribe((status) => { if (status === 'SUBSCRIBED') void ch.track({ at: Date.now() }); });
  watchAlert();
}

/* ---------------- повітряні тривоги ---------------- */

/** Місце й поточний стан (дані alerts.in.ua через наш сервер: cron щохвилини оновлює school_alert_state). */
async function fetchAlert(uid: number): Promise<AirAlert | null> {
  const [loc, st] = await Promise.all([
    sb.from('school_alert_locations').select('uid,name,kind').eq('uid', uid).maybeSingle(),
    sb.from('school_alert_state').select('status,since,checked_at').eq('uid', uid).maybeSingle(),
  ]);
  if (loc.error) throw loc.error;
  if (st.error) throw st.error;
  if (!loc.data) return null;
  const x = st.data as { status: unknown; since: string | null; checked_at: string | null } | null;
  return { uid, name: loc.data.name as string, kind: loc.data.kind as AirAlert['kind'], status: alertCode(x?.status ?? null), since: x?.since ?? null, checkedAt: x?.checked_at ?? null };
}

/** Легке оновлення лише стану тривоги — без перезавантаження всієї сім'ї. */
export async function refreshAlert(): Promise<void> {
  const uid = state.family?.alert_uid;
  if (!uid || !navigator.onLine) return;
  const air = await fetchAlert(uid).catch(() => undefined);
  if (air !== undefined && state.family?.alert_uid === uid) set({ air });
}

/** Щохвилини, поки вкладка на екрані (як в Android, лише на екрані), і одразу — коли до неї повернулись. */
let alertTimer: ReturnType<typeof setInterval> | undefined;
function watchAlert(): void {
  if (alertTimer) return;
  alertTimer = setInterval(() => { if (!document.hidden) void refreshAlert(); }, 60_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refreshAlert(); });
}

/** Довідник місць: oblast === null — області й окремі міста; інакше — райони й громади області. */
export async function alertLocations(oblast: number | null): Promise<AlertLoc[]> {
  const base = sb.from('school_alert_locations').select('uid,name,kind,oblast_uid,raion_uid');
  const { data, error } = await (oblast === null ? base.in('kind', ['oblast', 'city']) : base.eq('oblast_uid', oblast)).order('uid').limit(PAGE);
  if (error) throw error;
  return (data ?? []) as AlertLoc[];
}

/** Обрати (null — прибрати) місце для тривог. Лише батьки: RLS мовчки пропустить чужу зміну, тож перевіряємо рядок. */
export async function setAlertRegion(uid: number | null): Promise<string | null> {
  const fid = state.family?.id;
  if (!fid) return 'Немає сім’ї';
  const { data, error } = await sb.from('school_families').update({ alert_uid: uid }).eq('id', fid).select('id');
  if (error) return errText(error);
  if (!data?.length) return 'Змінити місце можуть лише батьки';
  const air = uid === null ? null : await fetchAlert(uid).catch(() => null);
  set((x) => { if (x.family) x.family = { ...x.family, alert_uid: uid }; x.air = air; });
  return null;
}

/** Push-підписка цього браузера (null — немає або браузер не підтримує). */
async function pushSubscription(): Promise<PushSubscription | null> {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    return (await reg?.pushManager?.getSubscription()) ?? null;
  } catch { return null; }
}

/**
 * Відв'язати браузер від push: інакше після виходу сюди й далі приходили б сповіщення попереднього акаунта,
 * а новий користувач не зміг би ввімкнути свої (рядок school_push належить іншому — RLS).
 * Спершу рядок на сервері (поки сесія ще жива), потім сама підписка — навіть якщо сервер недоступний:
 * тоді служба push відповість 410, і сервер прибере рядок сам.
 */
async function dropPush(): Promise<void> {
  const s = await pushSubscription();
  if (!s) return;
  try { await sb.from('school_push').delete().eq('endpoint', s.endpoint); } catch { /* офлайн */ }
  await s.unsubscribe().catch(() => false);
}

/** Підписка браузера лишилась від іншого акаунта (вихід до цього виправлення) — прибираємо, щоб не плутала. */
async function reconcilePush(): Promise<void> {
  const s = await pushSubscription();
  if (!s) return;
  const { data, error } = await sb.from('school_push').select('endpoint').eq('endpoint', s.endpoint).maybeSingle();
  if (error || data) return;
  await s.unsubscribe().catch(() => false);
  set({ pushOn: false });
}

export async function signOut(): Promise<void> {
  if (channel && realtime) await realtime.removeChannel(channel);
  channel = null;
  await dropPush();
  // scope 'local': якщо користувача вже немає на сервері (видалено), сесія однаково очищається.
  await sb.auth.signOut({ scope: 'local' });
  if (state.me) { store.set(SNAP + state.me.id, null); store.set(OUTBOX + state.me.id, null); }
  set({ view: 'auth', me: null, family: null, role: null, present: [], queued: 0, stale: false, pushOn: false, members: [], grades: [], ledger: [], challenges: [], homework: [], timetables: [], kid: null, air: null });
}

/**
 * Безповоротне видалення акаунта (RPC school_delete_account). Повертає текст помилки або null.
 * Спершу сервер; лише після його підтвердження чистимо локальні дані.
 */
export async function deleteAccount(): Promise<string | null> {
  if (!navigator.onLine) return 'Немає інтернету — видалення потребує зв’язку з сервером';
  const { error } = await sb.rpc('school_delete_account', {});
  if (error) return errText(error);
  await signOut();
  return null;
}

export function watchAuth(): void {
  let cur: string | null | undefined;
  sb.auth.onAuthStateChange((ev, session) => {
    if (session && realtime) realtime.setAuth(session.access_token);
    // Перехід із листа «Забули пароль?»: сесія вже піднята з адреси — просимо новий пароль.
    // Подія може прийти ще до підписки (чанк api вантажиться пізніше), тож дублюємо прапорцем з адреси.
    if (session && !recoveryAsked && (ev === 'PASSWORD_RECOVERY' || recovering)) {
      recoveryAsked = true;
      setTimeout(() => void import('./views/password').then((m) => m.finishRecovery(session.user.email)), 0);
    }
    const id = session?.user.id ?? null;
    if (id === cur) return;
    cur = id;
    setTimeout(() => void enter().then(flush).catch((e) => {
      if (session && isNetErr(e) && restoreSnapshot(session.user)) return;
      set({ view: 'offline', authMsg: { text: 'Помилка: ' + errText(e) } });
    }), 0);
  });
}

