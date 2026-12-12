import { FACTS } from '../data/facts';
import { set, state } from '../state';

/**
 * «Цікавий факт». Після входу факти беремо із сервера (school_facts_next): там їх сотні, і сервер
 * памʼятає, що вже показано, — тож повторів немає, доки не скінчаться всі. Показані надсилаємо
 * з наступним запитом. Без входу чи мережі — вбудований список (src/data/facts.ts).
 */
interface Fact { id: number; fact: string }

const BATCH = 10, REFILL_AT = 3;
let queue: Fact[] = [], shown: number[] = [], current: Fact | null = null;
let loading: Promise<void> | null = null, triedFor: string | null = null;

const isFact = (r: unknown): r is Fact =>
  !!r && typeof r === 'object' && typeof (r as Fact).id === 'number' && typeof (r as Fact).fact === 'string';

function refill(): Promise<void> {
  loading ??= (async () => {
    const sent = shown.slice();
    try {
      const { sb } = await import('../api');
      const { data, error } = await sb.rpc('school_facts_next', { p_seen: sent, n: BATCH });
      if (error || !Array.isArray(data)) return;
      shown = shown.filter((id) => !sent.includes(id));
      const have = new Set([...queue.map((f) => f.id), current?.id]);
      queue.push(...data.filter(isFact).filter((f) => !have.has(f.id)));
    } catch { /* офлайн: шматок api.ts не завантажився — лишаємось на вбудованих */ } finally {
      loading = null;
    }
  })();
  return loading;
}

function take(): boolean {
  const f = queue.shift();
  if (!f) return false;
  current = f;
  shown.push(f.id);
  if (queue.length < REFILL_AT) void refill();
  return true;
}

/** Текст поточного факту; після входу один раз підтягує перший факт із сервера. */
export function factText(): string {
  const me = state.me?.id ?? null;
  if (me && triedFor !== me) {
    triedFor = me;
    queue = [];
    shown = [];
    current = null;
    void refill().then(() => { if (!current && take()) set({}); });
  }
  if (!me) current = null;
  return current?.fact ?? FACTS[state.factIdx % FACTS.length]!;
}

/** «Ще факт»: наступний із сервера, а якщо його немає — з вбудованого списку. */
export async function nextFact(): Promise<void> {
  if (state.me) {
    if (!queue.length) await refill();
    if (take()) { set({}); return; }
  }
  current = null;
  set({ factIdx: state.factIdx + 1 });
}
