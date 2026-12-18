import { describe, expect, it } from 'vitest';
import { DEFAULT_RATES, PAPERS, autoRewards, bestTenRun, currentRun, gradeValue, PASS, levelOf, paperFor, parseSettings, payoutsByMonth, starsOn, totals, type Challenge, type Grade, type Ledger } from '../../src/features/rewards';

let n = 0;
const g = (grade: number, date: string, subject = 'Математика', status: Grade['status'] = 'approved', amount: number | null = null): Grade =>
  ({ id: 'g' + ++n, child_id: 'k', subject, grade, date, status, amount, created_at: `${date}T10:${String(n).padStart(2, '0')}` });

describe('gradeValue', () => {
  it('використовує зафіксовану суму, інакше курс', () => {
    expect(gradeValue({ grade: 12, amount: 999 }, DEFAULT_RATES)).toBe(999);
    expect(gradeValue({ grade: 12, amount: null }, DEFAULT_RATES)).toBe(300);
    expect(gradeValue({ grade: 13, amount: null }, DEFAULT_RATES)).toBe(0);
  });
});

describe('parseSettings', () => {
  it('ігнорує сміття і затискає межі', () => {
    const s = parseSettings({ 12: '200', x: 5, streak_len: 1, streak_min: 99, streak_bonus: -5 });
    expect(s.rates[12]).toBe(200);
    expect(s.rates[1]).toBe(-300);
    expect(s.streak).toEqual({ len: 2, min: 12, bonus: 0 });
  });
  it('повертає дефолти для null', () => {
    expect(parseSettings(null).streak).toEqual({ len: 5, min: 7, bonus: 50 });
    expect(parseSettings(null).prices).toEqual({ star: 50, quiz: 20 });
  });
  it('ціни зірки й вікторини: з курсу, затиснуті 0…1000, сміття → дефолт', () => {
    expect(parseSettings({ star_price: 30, quiz_price: '15' }).prices).toEqual({ star: 30, quiz: 15 });
    expect(parseSettings({ star_price: -5, quiz_price: 99999 }).prices).toEqual({ star: 0, quiz: 1000 });
    expect(parseSettings({ star_price: 'багато', quiz_price: null }).prices).toEqual({ star: 50, quiz: 20 });
  });
  it('ціни не потрапляють у курс оцінок', () => {
    expect(Object.keys(parseSettings({ star_price: 30, quiz_price: 15 }).rates)).toHaveLength(12);
  });
});

describe('зірки за поведінку', () => {
  const l = (id: string, child: string, date: string, src: 'star' | 'quiz' | null, t = 'T10:00'): Ledger =>
    ({ id, child_id: child, kind: 'bonus', amount: 50, note: '', date, created_at: date + t, src });
  it('лише зірки цієї дитини за цей день, найновіша — остання', () => {
    const ledger = [l('a', 'k1', '2026-11-25', 'star', 'T12:00'), l('b', 'k1', '2026-11-25', 'star', 'T09:00'), l('c', 'k1', '2026-11-24', 'star'),
      l('d', 'k2', '2026-11-25', 'star'), l('e', 'k1', '2026-11-25', 'quiz'), l('f', 'k1', '2026-11-25', null)];
    expect(starsOn(ledger, 'k1', '2026-11-25').map((x) => x.id)).toEqual(['b', 'a']);
  });
  it('зірки й вікторина рахуються в гаманці як бонус (і старими версіями теж)', () => {
    const t = totals([], [l('a', 'k1', '2026-11-25', 'star'), l('b', 'k1', '2026-11-25', 'quiz')], [], DEFAULT_RATES, '2026-11-25', '2026-11-24');
    expect(t.today).toBe(100);
    expect(t.balance).toBe(100);
  });
});

describe('серії', () => {
  const streak = { len: 3, min: 7, bonus: 50 };
  it('нараховує бонус кожні N поспіль і скидає лічильник', () => {
    const a = [g(8, '2026-09-01'), g(9, '2026-09-02'), g(10, '2026-09-03'), g(7, '2026-09-04')];
    const r = autoRewards(a, [], streak);
    expect(r).toHaveLength(1);
    expect(r[0]!.date).toBe('2026-09-03');
    expect(currentRun(a, streak)).toBe(1);
  });
  it('низька оцінка обриває серію', () => {
    const a = [g(8, '2026-09-01'), g(3, '2026-09-02'), g(10, '2026-09-03'), g(10, '2026-09-04')];
    expect(autoRewards(a, [], streak)).toHaveLength(0);
    expect(currentRun(a, streak)).toBe(2);
  });
});

describe('челенджі', () => {
  const c: Challenge = { id: 'c1', child_id: 'k', title: '2 десятки з математики', subject: 'Математика', min_grade: 10, need: 2, reward: 100, start_date: '2026-09-01', end_date: '2026-09-07' };
  it('зараховує лише відповідні оцінки в межах дат', () => {
    const a = [g(10, '2026-08-31'), g(11, '2026-09-02', 'Англ. мова'), g(12, '2026-09-03'), g(10, '2026-09-05')];
    const r = autoRewards(a, [c], { len: 99, min: 7, bonus: 0 });
    expect(r).toEqual([expect.objectContaining({ amount: 100, date: '2026-09-05' })]);
  });
  it('не зараховує невиконаний', () => {
    expect(autoRewards([g(12, '2026-09-03')], [c], { len: 99, min: 7, bonus: 0 })).toHaveLength(0);
  });
});

describe('payoutsByMonth', () => {
  it('сумує лише виплати по місяцях, новіші вгорі', () => {
    const p = (id: string, date: string, amount: number, kind: Ledger['kind'] = 'payout'): Ledger => ({ id, child_id: 'k', kind, amount, note: '', date, created_at: date });
    expect(payoutsByMonth([p('a', '2026-10-02', 640), p('b', '2026-12-14', 1000), p('c', '2026-10-24', 400), p('d', '2026-12-17', 1000), p('e', '2026-11-05', 99, 'bonus')]))
      .toEqual([['2026-12', 2000], ['2026-10', 1040]]);
    expect(payoutsByMonth([])).toEqual([]);
  });
});

describe('totals', () => {
  it('рахує періоди й баланс з виплатами', () => {
    const a = [g(12, '2026-09-21'), g(4, '2026-09-25'), g(10, '2026-08-30')];
    const l: Ledger[] = [
      { id: 'l1', child_id: 'k', kind: 'bonus', amount: 50, note: '', date: '2026-09-25', created_at: 'x' },
      { id: 'l2', child_id: 'k', kind: 'payout', amount: 100, note: '', date: '2026-09-25', created_at: 'y' },
    ];
    const t = totals(a, l, [], DEFAULT_RATES, '2026-09-25', '2026-09-21');
    expect(t.today).toBe(-100 + 50);
    expect(t.week).toBe(300 - 100 + 50);
    expect(t.month).toBe(300 - 100 + 50);
    expect(t.earned).toBe(300 - 100 + 50 + 200);
    expect(t.balance).toBe(t.earned - 100);
  });
});

it('рівні по 50 XP', () => {
  expect(levelOf(0)).toBe(1);
  expect(levelOf(49)).toBe(1);
  expect(levelOf(50)).toBe(2);
});

describe('зараховано', () => {
  it('платиться як 7 і не рве серію', () => {
    const s = { len: 3, min: 10, bonus: 50 };
    const a = [g(10, '2026-10-01'), g(PASS, '2026-10-02'), g(11, '2026-10-03'), g(12, '2026-10-04')];
    expect(gradeValue(g(PASS, '2026-10-02'), DEFAULT_RATES)).toBe(DEFAULT_RATES[7]);
    expect(autoRewards(a, [], s)).toHaveLength(1);
    expect(currentRun(a, s)).toBe(0);
    expect(bestTenRun(a)).toBe(3);
  });
});

describe('папір', () => {
  it('рівні — як в Android (Trophies.PAPERS)', () => {
    expect(PAPERS.map(([k, , l]) => `${k}:${l}`)).toEqual(['grid:1', 'lines:2', 'dots:4', 'graph:6', 'kraft:9']);
  });
  it('лише відкритий на рівні, інакше клітинка', () => {
    expect(paperFor('lines', 2)).toBe('lines');
    expect(paperFor('kraft', 8)).toBe('grid');
    expect(paperFor('kraft', 99)).toBe('kraft');
    expect(paperFor(null, 99)).toBe('grid');
    expect(paperFor('невідомо', 99)).toBe('grid');
  });
});
