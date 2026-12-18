import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const REF = 'vkwkyhjjjmcpmiakxohw';
const today = '2026-09-22';

/** Розклад Стаса (як приклад за замовчуванням): у вівторок є Інформатика — під неї домашка h1. */
const TIMETABLE = {
  child_id: 'k1',
  bells: [['8:30', '9:15'], ['9:25', '10:10'], ['10:30', '11:15'], ['11:25', '12:10'], ['12:30', '13:15'], ['13:35', '14:20'], ['14:30', '15:15']],
  week: [
    ['Математика', 'Всесв. історія', 'Література', 'Англ. мова', 'Укр. мова', 'STEM'],
    ['Література', 'Інформатика', 'Укр. мова', 'Географія', 'Математика', 'Фіз-ра'],
    ['Англ. мова', 'Математика', 'Технології', 'Укр. мова', 'Громад. освіта', 'Довкілля', 'STEM'],
    ['Математика', 'Укр. мова', 'Географія', 'Фіз-ра', 'Англ. мова', 'Мистецтво', 'ЗБД'],
    ['Всесв. історія', 'Англ. мова', 'Література', 'Фіз-ра', 'Довкілля', 'Математика'],
  ].map((d) => d.map((x) => ({ s: x }))),
  holidays: [],
  // 2026-09-22 — вівторок: футбол сьогодні, програмування в середу.
  activities: [
    { t: 'Футбол', e: '⚽', d: [2, 4], a: '16:00', b: '17:30', p: 'Стадіон', n: 'форма, бутси' },
    { t: 'Програмування', e: '💻', d: [3], a: '18:00', b: '19:00', p: null, n: null },
  ],
};

/** Питання з сервера: [id, питання, перемішані варіанти, правильна відповідь]. */
const QUIZ: [number, string, string[], string][] = [
  [1, 'Скільки буде 7 × 8?', ['54', '56', '64', '48'], '56'],
  [2, 'Столиця Австралії?', ['Сідней', 'Перт', 'Канберра', 'Мельбурн'], 'Канберра'],
  [3, 'Яка планета найбільша?', ['Земля', 'Юпітер', 'Сатурн', 'Нептун'], 'Юпітер'],
];

/** Сьогоднішні відповіді дитини, які бачать батьки (RPC school_quiz_today). */
const KID_ANSWERS = [
  { quiz_id: 1, q: 'Скільки буде 7 × 8?', answer: '56', right_answer: '56', correct: true, paid: 20, answered_at: today + 'T09:10:00Z' },
  { quiz_id: 2, q: 'Столиця Австралії?', answer: 'Сідней', right_answer: 'Канберра', correct: false, paid: 0, answered_at: today + 'T09:11:00Z' },
];

async function mockFamily(page: Page, role: 'parent' | 'child', noKids = false, { timetable = true, family = true } = {}) {
  const meId = role === 'parent' ? 'p1' : 'k1';
  const user = { id: meId, aud: 'authenticated', role: 'authenticated', email: `${meId}@test.ua`, user_metadata: {}, app_metadata: {} };
  const exp = Math.floor(new Date('2026-09-23').getTime() / 1000);
  await page.addInitScript(([ref, u, e]) => {
    localStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify({ access_token: 'x.eyJzdWIiOiJ4In0.x', refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: e, user: u }));
  }, [REF, user, exp] as const);
  const members = [
    { user_id: 'p1', role: 'parent', name: 'Тато', goal_title: '', goal_amount: 0, avatar: '', theme: '' },
    { user_id: 'k1', role: 'child', name: 'Стас', goal_title: 'Електробайк', goal_amount: 2000, avatar: '🦊', theme: '' },
  ];
  if (noKids) members.pop();
  const grades = [
    { id: 'g1', child_id: 'k1', subject: 'Математика', grade: 12, date: today, status: 'approved', amount: 150, created_at: today + 'T09:00' },
    { id: 'g2', child_id: 'k1', subject: 'Англ. мова', grade: 4, date: today, status: 'pending', amount: null, created_at: today + 'T10:00' },
  ];
  const json = (b: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
  await page.route(`https://${REF}.supabase.co/**`, (r) => {
    const u = new URL(r.request().url());
    const p = u.pathname, sel = u.searchParams.get('select') ?? '';
    if (p.endsWith('/auth/v1/user')) return r.fulfill(json(user));
    if (p.endsWith('/school_members')) return r.fulfill(json(sel.startsWith('family_id') ? (family ? [{ family_id: 'f1', role }] : []) : members));
    if (p.endsWith('/school_timetables')) return r.fulfill(json(timetable && !noKids ? [TIMETABLE] : []));
    if (p.endsWith('/school_families')) return r.fulfill(json({ id: 'f1', name: 'Сімʼя Тест', invite_code: 'ABC123', rates: {} }));
    if (p.endsWith('/school_grades')) return r.fulfill(json(grades));
    if (p.endsWith('/school_ledger')) return r.fulfill(json([{ id: 'l1', child_id: 'k1', kind: 'bonus', amount: 50, note: 'Молодець', date: today, created_at: today + 'T11:00' }]));
    if (p.endsWith('/school_challenges')) return r.fulfill(json([{ id: 'c1', child_id: 'k1', title: '2 дванадцятки', subject: null, min_grade: 12, need: 2, reward: 100, start_date: today, end_date: '2026-09-28' }]));
    if (p.endsWith('/school_homework')) return r.fulfill(json([{ id: 'h1', child_id: 'k1', subject: 'Інформатика', due: today, text: 'Презентація', done: false }]));
    if (p.includes('/rpc/school_parent_code')) return r.fulfill(json('PARENT01'));
    if (p.includes('/rpc/school_quiz_round')) return r.fulfill(json(QUIZ.map(([id, q, options]) => ({ id, q, options }))));
    if (p.includes('/rpc/school_quiz_answer')) {
      const b = r.request().postDataJSON() as { p_id: number; p_answer: string };
      const right = QUIZ.find(([id]) => id === b.p_id)![3], correct = b.p_answer === right;
      return r.fulfill(json({ correct, right, paid: correct && role === 'child' ? 20 : 0, first: true, left: role === 'child' ? 2 : 0 }));
    }
    if (p.includes('/rpc/school_quiz_today')) return r.fulfill(json(KID_ANSWERS));
    return r.fulfill(json([]));
  });
  await page.clock.install({ time: new Date(today + 'T09:40:00') });
}

for (const role of ['child', 'parent'] as const) {
  test(`головний екран: ${role}`, async ({ page }) => {
    await mockFamily(page, role);
    await page.goto('/');
    await expect(page.locator('.prof')).toBeVisible();
    await expect(page.locator('.day.today')).toContainText('ДЗ');
    // Позашкільні заняття: картка «Після школи» і речі в рюкзаку.
    await expect(page.locator('.after')).toContainText('Футбол');
    await expect(page.locator('.after')).toContainText('16:00 – 17:30');
    await expect(page.locator('.club-bag')).toContainText('форма, бутси');
    await expect(page.locator('.bnav .nb')).toHaveCount(2);
    await page.goto('/#grades');
    await expect(page.locator('.sum')).toContainText('+200 ₴');
    await expect(page.locator('.gi.wait')).toContainText('чекає підтвердження');
    if (role === 'parent') {
      await expect(page.getByRole('button', { name: 'Підтвердити', exact: true })).toBeVisible();
      await expect(page.getByRole('tab', { name: /Стас/ })).toHaveAttribute('aria-selected', 'true');
    } else {
      await expect(page.getByRole('button', { name: 'Підтвердити', exact: true })).toHaveCount(0);
    }
    for (const tab of ['today', 'grades', 'hw', 'me'])
    for (const scheme of ['light', 'dark'] as const) {
      await page.goto('/#' + tab);
      await expect(page.locator('main')).not.toContainText('Завантаження');
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
      expect(r.violations.map((v) => `${tab} ${scheme} ${v.id}: ${v.nodes.map((n) => n.target.join(' ') + ' ' + (n.any[0]?.message ?? '')).join(' | ')}`)).toEqual([]);
    }
  });
}

test('вікторина: відповідь перевіряє сервер, дитина бачить гроші', async ({ page }) => {
  await mockFamily(page, 'child');
  await page.goto('/');
  const quiz = page.locator('.quiz');
  await expect(quiz).toContainText('Правильна відповідь — +20 ₴');
  await expect(quiz).toContainText('Скільки буде 7 × 8?');
  const sent = page.waitForRequest('**/rpc/school_quiz_answer');
  await quiz.getByRole('button', { name: '56', exact: true }).click();
  expect((await sent).postDataJSON()).toEqual({ p_id: 1, p_answer: '56' });
  await expect(quiz.locator('.ans button.ok')).toHaveText('56');
  await page.clock.runFor(1000);
  await expect(quiz).toContainText('Столиця Австралії?');
  await quiz.getByRole('button', { name: 'Сідней' }).click();
  await expect(quiz.locator('.ans button.no')).toHaveText('Сідней');
  await expect(quiz.locator('.ans button.ok')).toHaveText('Канберра');
  await page.clock.runFor(1000);
  await quiz.getByRole('button', { name: 'Юпітер' }).click();
  await page.clock.runFor(1000);
  await expect(quiz).toContainText('2/3');
  await expect(quiz).toContainText('+40 ₴ у гаманець');
});

test('батьки бачать, як дитина сьогодні відповідала у вікторині, і можуть пограти самі', async ({ page }) => {
  await mockFamily(page, 'parent');
  const asked = page.waitForRequest('**/rpc/school_quiz_today');
  await page.goto('/');
  expect((await asked).postDataJSON()).toEqual({ p_child: 'k1' });
  const quiz = page.locator('.quiz');
  await expect(quiz).toContainText('Стас сьогодні: 2 відповіді, 1 правильно — +20 ₴');
  await expect(quiz.locator('.qa li.ok')).toContainText('Скільки буде 7 × 8?');
  await expect(quiz.locator('.qa li.no')).toContainText('Сідней · правильно: Канберра');
  await quiz.getByRole('button', { name: 'Пограти самому' }).click();
  await expect(quiz).toContainText('Гроші за правильні відповіді отримує дитина');
  await expect(quiz).toContainText('Скільки буде 7 × 8?');
  await quiz.getByRole('button', { name: 'Відповіді дитини' }).click();
  await expect(quiz.locator('.qa li')).toHaveCount(2);
});

test('цікаві факти — із сервера, показані він запамʼятовує', async ({ page }) => {
  await mockFamily(page, 'child');
  const asked: number[][] = [];
  await page.route('**/rpc/school_facts_next', (r) => {
    const b = r.request().postDataJSON() as { p_seen: number[]; n: number };
    asked.push(b.p_seen);
    const all = [{ id: 501, fact: 'Перший факт із сервера 🧪' }, { id: 502, fact: 'Другий факт із сервера 🔭' }];
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(all.filter((f) => !b.p_seen.includes(f.id))) });
  });
  await page.goto('/');
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Цікавий факт' }) });
  await expect(card).toContainText('Перший факт із сервера');
  await expect.poll(() => asked.some((s) => s.includes(501))).toBe(true); // показаний — передано серверу
  await card.getByRole('button', { name: 'Ще факт' }).click();
  await expect(card).toContainText('Другий факт із сервера');
});

test('цікаві факти: сервер не відповідає — вбудовані', async ({ page }) => {
  await mockFamily(page, 'child');
  await page.route('**/rpc/school_facts_next', (r) => r.fulfill({ status: 500, body: '{}' }));
  await page.goto('/');
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Цікавий факт' }) });
  const first = await card.locator('p').innerText();
  expect(first.length).toBeGreaterThan(5);
  await card.getByRole('button', { name: 'Ще факт' }).click();
  await expect(card.locator('p')).not.toHaveText(first);
});

test('батьки вказують клас дитини для вікторини', async ({ page }) => {
  await mockFamily(page, 'parent');
  await page.goto('/');
  const quiz = page.locator('.quiz');
  await quiz.getByRole('button', { name: /Вказати клас/ }).click();
  await page.getByRole('dialog').locator('input').fill('13');
  await page.getByRole('button', { name: 'Готово' }).click();
  await expect(page.locator('.toast.err')).toContainText('від 1 до 11');
  await quiz.getByRole('button', { name: /Вказати клас/ }).click();
  await page.getByRole('dialog').locator('input').fill('6');
  const sent = page.waitForRequest('**/rpc/school_set_class');
  await page.getByRole('button', { name: 'Готово' }).click();
  expect((await sent).postDataJSON()).toEqual({ p_child: 'k1', p_class: 6 });
});

test('батьки: дитина ще не грала — пояснення про сповіщення', async ({ page }) => {
  await mockFamily(page, 'parent');
  await page.route('**/rpc/school_quiz_today', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await page.goto('/');
  await expect(page.locator('.quiz')).toContainText('Стас: сьогодні відповідей у вікторині ще немає');
});

test('батьки без інтернету — пояснення й «Спробувати ще раз» для відповідей дитини', async ({ page }) => {
  await mockFamily(page, 'parent');
  await page.route('**/rpc/school_quiz_today', (r) => r.abort('internetdisconnected'));
  await page.goto('/');
  const quiz = page.locator('.quiz');
  await expect(quiz).toContainText('Стас: не вдалося завантажити відповіді');
  await page.unroute('**/rpc/school_quiz_today');
  await quiz.getByRole('button', { name: 'Спробувати ще раз' }).click();
  await expect(quiz.locator('.qa li')).toHaveCount(2);
});

test('вікторина без інтернету — пояснення й «Спробувати ще раз»', async ({ page }) => {
  await mockFamily(page, 'child');
  await page.route('**/rpc/school_quiz_round', (r) => r.abort('internetdisconnected'));
  await page.goto('/');
  const quiz = page.locator('.quiz');
  await expect(quiz).toContainText('не вдалося завантажити питання');
  await page.unroute('**/rpc/school_quiz_round');
  await quiz.getByRole('button', { name: 'Спробувати ще раз' }).click();
  await expect(quiz).toContainText('Скільки буде 7 × 8?');
});

test('зірки за поведінку ставлять батьки — це бонус у гаманці', async ({ page }) => {
  await mockFamily(page, 'parent');
  await page.goto('/');
  const card = page.locator('.fun');
  await expect(card).toContainText('Зірки за поведінку сьогодні');
  const post = page.waitForRequest((r) => r.url().includes('/school_ledger') && r.method() === 'POST');
  await card.getByRole('button', { name: /\+50 ₴/ }).click();
  expect((await post).postDataJSON()).toMatchObject({ family_id: 'f1', child_id: 'k1', kind: 'bonus', amount: 50, src: 'star', note: '⭐ За поведінку' });
});

test('дитина зірку собі не ставить — лише бачить, скільки вона дає', async ({ page }) => {
  await mockFamily(page, 'child');
  await page.goto('/');
  const card = page.locator('.fun');
  await expect(card).toContainText('Зірки ставлять батьки за добру поведінку — кожна +50 ₴');
  await expect(card.getByRole('button', { name: /\+50 ₴/ })).toHaveCount(0);
  await expect(card.getByRole('button', { name: /зірка/i })).toHaveCount(0);
});

test('батьки бачать і змінюють ціну зірки й вікторини в курсі', async ({ page }) => {
  await mockFamily(page, 'parent');
  await page.goto('/#me');
  // Чекаємо, поки завантажаться дані сім'ї (код для батьків приходить останнім) — інакше вони перезапишуть поле.
  await expect(page.getByRole('button', { name: 'PARENT01' })).toBeVisible();
  await expect(page.getByLabel('Зірка за поведінку, гривень')).toHaveValue('50');
  await expect(page.getByLabel('Правильна відповідь у вікторині, гривень')).toHaveValue('20');
  await page.getByLabel('Зірка за поведінку, гривень').fill('30');
  await page.getByLabel('Оцінка 12, гривень').fill('333');
  // Сторінка перемальовується щосекунди (годинник) — введене не повинно скидатися, поки батьки друкують.
  await page.waitForTimeout(1500);
  await expect(page.getByLabel('Оцінка 12, гривень')).toHaveValue('333');
  await expect(page.getByLabel('Зірка за поведінку, гривень')).toHaveValue('30');
  const patch = page.waitForRequest((r) => r.url().includes('/school_families') && r.method() === 'PATCH');
  await page.getByRole('button', { name: 'Зберегти курс' }).click();
  expect((await patch).postDataJSON()).toMatchObject({ rates: { star_price: 30, quiz_price: 20, 12: 333, 11: 250 } });
});

test('на кнопках оцінок видно, скільки вони дають', async ({ page }) => {
  await mockFamily(page, 'child');
  await page.goto('/#grades');
  await expect(page.getByRole('button', { name: 'Оцінка 12 +300 ₴' })).toContainText('+300 ₴');
  await expect(page.getByRole('button', { name: 'Оцінка 1 -300 ₴' })).toContainText('-300 ₴');
});

test('батьки без дітей бачать картку запрошення з кодом', async ({ page }) => {
  await mockFamily(page, 'parent', true);
  await page.goto('/#grades');
  await expect(page.getByRole('heading', { name: 'Запросіть дитину' })).toBeVisible();
  await expect(page.locator('.invite .code')).toHaveText('ABC123');
});

test('онбординг дитини показується один раз', async ({ page }) => {
  await mockFamily(page, 'child');
  await page.goto('/#grades');
  const intro = page.getByRole('heading', { name: /Як це працює/ });
  await expect(intro).toBeVisible();
  await page.getByRole('button', { name: /поїхали/ }).click();
  await expect(intro).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.sum')).toBeVisible();
  await expect(intro).toHaveCount(0);
});

test('офлайн: оцінка стає в чергу, видна одразу й відправляється після підключення', async ({ page, context }) => {
  await mockFamily(page, 'child');
  await page.goto('/#grades');
  await expect(page.locator('.sum')).toBeVisible();
  const posts: unknown[] = [];
  await page.route('**/rest/v1/school_grades*', (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    posts.push(r.request().postDataJSON());
    return r.fulfill({ status: 201, body: '' });
  });
  await context.setOffline(true);
  await expect(page.locator('.offline')).toBeVisible();
  await page.getByRole('button', { name: /Оцінка 11/ }).click();
  await expect(page.locator('.offline')).toContainText('1');
  expect(posts).toHaveLength(0);
  await context.setOffline(false);
  await expect(page.locator('.offline')).toHaveCount(0);
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ child_id: 'k1', grade: 11, status: 'pending', amount: null });
  expect(await page.evaluate(() => localStorage.getItem('outbox:k1'))).toBeNull();
});

test('історія оцінок: старі записи не зникають, а відкриваються кнопкою «Показати ще»', async ({ page }) => {
  await mockFamily(page, 'child');
  // 70 оцінок за 70 днів; найстаріша — єдина з географії. Раніше історія обрізалась на 60 записах.
  const day = (i: number) => new Date(Date.parse(today) - i * 864e5).toISOString().slice(0, 10);
  const many = Array.from({ length: 70 }, (_, i) => ({
    id: `h${i}`, child_id: 'k1', subject: i === 69 ? 'Географія' : 'Математика', grade: 9, date: day(i),
    status: 'approved', amount: 100, created_at: day(i) + 'T09:00',
  }));
  await page.route('**/rest/v1/school_grades*', (r) => (r.request().method() === 'GET'
    ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(many) }) : r.fallback()));
  await page.goto('/#grades');
  const list = page.locator('#gl');
  await expect(list.locator('.gi').first()).toBeVisible();
  await expect(list).not.toContainText('Географія');
  await list.getByRole('button', { name: /Показати ще/ }).click();
  await expect(list).toContainText('Географія');
  await expect(list.getByRole('button', { name: /Показати ще/ })).toHaveCount(0);
});

test('гроші: скільки вже виплачено — усього й по місяцях', async ({ page }) => {
  await mockFamily(page, 'parent');
  const pay = (id: string, date: string, amount: number) => ({ id, child_id: 'k1', kind: 'payout', amount, note: 'Виплачено', date, created_at: date + 'T12:00' });
  const ledger = [pay('p1', '2026-09-02', 500), pay('p2', '2026-09-20', 250), pay('p3', '2026-08-14', 1000), pay('p4', '2025-12-30', 40),
    { id: 'b1', child_id: 'k1', kind: 'bonus', amount: 70, note: 'Бонус', date: '2026-09-03', created_at: '2026-09-03T12:00' }];
  await page.route('**/rest/v1/school_ledger*', (r) => (r.request().method() === 'GET'
    ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ledger) }) : r.fallback()));
  await page.goto('/#grades');
  const card = page.getByRole('region', { name: /Виплачено/ });
  await expect(card.locator('.big2')).toHaveText('1790 ₴');
  await expect(card.locator('.kv')).toHaveText([/Вересень\s*750 ₴/, /Серпень\s*1000 ₴/, /Грудень 2025\s*40 ₴/]);
});

test('без мережі при старті показує збережені дані', async ({ page }) => {
  await mockFamily(page, 'child');
  await page.goto('/#hw');
  await expect(page.getByText('Презентація')).toBeVisible();
  await page.route(`https://${REF}.supabase.co/**`, (r) => r.abort('internetdisconnected'));
  await page.reload();
  await expect(page.getByText('Презентація')).toBeVisible();
});

test('Command Palette: Ctrl+K, навігація й швидка оцінка', async ({ page }) => {
  await mockFamily(page, 'parent');
  await page.goto('/#grades');
  await expect(page.locator('.sum')).toBeVisible();
  const post = page.waitForRequest((r) => r.method() === 'POST' && r.url().includes('school_grades'));
  await page.keyboard.press('Control+k');
  const box = page.getByRole('combobox');
  await expect(box).toBeFocused();
  await box.fill('11 матем вчора');
  await expect(page.getByRole('option').first()).toContainText('11 · Математика');
  const a11y = await new AxeBuilder({ page }).include('dialog').withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
  expect(a11y.violations.map((v) => v.id)).toEqual([]);
  await page.keyboard.press('Enter');
  expect((await post).postDataJSON()).toMatchObject({ grade: 11, subject: 'Математика', child_id: 'k1', status: 'approved', date: '2026-09-21' });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('3');
  await expect(page).toHaveURL(/#hw\?kid=k1$/);
});

test('увійшов без розкладу: замість чужого прикладу — «Заповнити розклад»', async ({ page }) => {
  await mockFamily(page, 'child', false, { timetable: false });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Розклад ще не заповнено' })).toBeVisible();
  await expect(page.locator('.day')).toHaveCount(0);
  await expect(page.locator('.now')).toHaveCount(0);
  await page.getByRole('button', { name: /Заповнити розклад/ }).click();
  await expect(page.getByRole('heading', { name: /Розклад · Стас/ })).toBeVisible();
});

test('увійшов, але ще не в сім’ї: підказка веде в «Профіль»', async ({ page }) => {
  await mockFamily(page, 'parent', false, { family: false });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Розклад ще не заповнено' })).toBeVisible();
  await expect(page.locator('.day')).toHaveCount(0);
  await page.getByRole('button', { name: 'Перейти в «Профіль»' }).click();
  await expect(page).toHaveURL(/#me$/);
});

test('профіль: батьки змінюють своє ім’я й назву сім’ї', async ({ page }) => {
  await mockFamily(page, 'parent');
  await page.goto('/#me');
  const patch = (table: string) => page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes(table));
  await page.getByRole('button', { name: /Ім’я/ }).click();
  await page.getByRole('dialog').locator('input').fill('  Сергій Петрович  ');
  let req = patch('school_members');
  await page.getByRole('button', { name: 'Готово' }).click();
  expect((await req).postDataJSON()).toEqual({ name: 'Сергій Петрович' });
  expect((await req).url()).toContain('user_id=eq.p1');

  await page.getByRole('button', { name: /Назва сім’ї/ }).click();
  await page.getByRole('dialog').locator('input').fill('Сім’я Коваленків');
  req = patch('school_families');
  await page.getByRole('button', { name: 'Готово' }).click();
  expect((await req).postDataJSON()).toEqual({ name: 'Сім’я Коваленків' });
});

test('профіль: дитина не бачить зміну назви сім’ї', async ({ page }) => {
  await mockFamily(page, 'child');
  await page.goto('/#me');
  await expect(page.getByRole('button', { name: /Ім’я/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Назва сім’ї/ })).toHaveCount(0);
});

test('вступ у сім’ю без імені не пускає', async ({ page }) => {
  await mockFamily(page, 'child', false, { family: false });
  let rpc = 0;
  await page.route('**/rest/v1/rpc/school_join_family', (r) => { rpc++; return r.fulfill({ status: 204, body: '' }); });
  await page.goto('/#me');
  await page.getByPlaceholder('Код запрошення').fill('ABC123');
  await page.getByRole('button', { name: /Приєднатися/ }).click();
  await expect(page.getByRole('status')).toContainText('Напиши своє ім’я');
  await expect(page.getByPlaceholder("Твоє ім'я")).toBeFocused();
  expect(rpc).toBe(0);
});

test('«Забули пароль?» надсилає лист на введену пошту', async ({ page }) => {
  let body: unknown = null, url = '';
  await page.route(`https://${REF}.supabase.co/auth/v1/recover**`, (r) => {
    body = r.request().postDataJSON(); url = r.request().url();
    return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await page.goto('/#me');
  await page.locator('#gEmail').fill('kid@test.ua');
  await page.getByRole('button', { name: 'Забули пароль?' }).click();
  await expect(page.getByRole('dialog')).toContainText('kid@test.ua');
  expect(body).toMatchObject({ email: 'kid@test.ua' });
  expect(decodeURIComponent(url)).toContain('redirect_to=http://localhost');
});

test('«Змінити пароль» у профілі: двічі, перевірка збігу, збереження', async ({ page }) => {
  await mockFamily(page, 'parent');
  const puts: unknown[] = [];
  await page.route(`https://${REF}.supabase.co/auth/v1/user`, (r) => {
    if (r.request().method() === 'PUT') puts.push(r.request().postDataJSON());
    return r.fallback();
  });
  // Have I Been Pwned: «password1» — злитий (SHA-1 E38AD…), решта — ні. У мережу йде лише префікс із 5 символів.
  const ranges: string[] = [];
  await page.route('https://api.pwnedpasswords.com/range/*', (r) => {
    const prefix = r.request().url().split('/').pop()!;
    ranges.push(prefix);
    return r.fulfill({ body: prefix === 'E38AD' ? '214943DAAD1D64C102FAEC29DE4AFE9DA3D:2400000\r\n' : '0000000000000000000000000000000000A:0\r\n' });
  });
  await page.goto('/#me');
  const change = page.getByRole('button', { name: /Змінити пароль/ });
  const enter = async (v: string) => { await page.getByRole('dialog').locator('input[type=password]').fill(v); await page.getByRole('button', { name: 'Готово' }).click(); };
  await change.click();
  // Пароль зберігається в менеджері паролів саме для пошти цього акаунта.
  await expect(page.getByRole('dialog').locator('input[autocomplete="username"]')).toHaveValue('p1@test.ua');
  await enter('short');
  await expect(page.locator('.toast', { hasText: 'від 8 символів' })).toBeVisible();
  await change.click(); await enter('password1');
  await expect(page.locator('.toast', { hasText: 'витікав' })).toBeVisible();
  expect(ranges).toContain('E38AD');
  expect(ranges.every((x) => /^[0-9A-F]{5}$/.test(x))).toBe(true);
  await change.click(); await enter('newpass1'); await enter('newpass2');
  await expect(page.locator('.toast', { hasText: 'не збігаються' })).toBeVisible();
  expect(puts).toHaveLength(0);
  await change.click(); await enter('newpass1'); await enter('newpass1');
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0]).toMatchObject({ password: 'newpass1' });
});

test('посилання з листа відкриває «Задай новий пароль»', async ({ page }) => {
  await mockFamily(page, 'parent');
  await page.addInitScript(() => localStorage.clear());
  await page.goto('/#access_token=x.eyJzdWIiOiJ4In0.x&expires_at=1790000000&expires_in=3600&refresh_token=r&token_type=bearer&type=recovery');
  await expect(page.getByRole('dialog')).toContainText('Задай новий пароль');
  await expect(page).not.toHaveURL(/access_token/);
});

test('посилання з листа, коли вже увійшли на цьому пристрої, теж просить новий пароль', async ({ page }) => {
  await mockFamily(page, 'parent');
  await page.goto('/#access_token=x.eyJzdWIiOiJ4In0.x&expires_at=1790000000&expires_in=3600&refresh_token=r&token_type=bearer&type=recovery');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Задай новий пароль');
  await expect(page).not.toHaveURL(/access_token/);
  // Менеджер паролів має зберегти пароль саме для цього акаунта, а не вгадувати серед збережених.
  await expect(dialog.locator('input[autocomplete="username"]')).toHaveValue('p1@test.ua');
  await expect(dialog.locator('input[autocomplete="new-password"]')).toBeFocused();
  // Дотик біля краю вікна (його внутрішнє поле) і повз вікно не губить введення пароля.
  await dialog.click({ position: { x: 6, y: 6 } });
  await page.mouse.click(3, 3);
  await expect(dialog).toBeVisible();
  // Скасували — підказка, де задати пароль потім, а не тиша.
  await dialog.getByRole('button', { name: 'Скасувати' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Пароль не змінено')).toBeVisible();
});

test('посилання з листа, запрошеного в Android-застосунку (?code=), — пояснення, адреса чиста', async ({ page }) => {
  await mockFamily(page, 'parent');
  await page.goto('/?code=0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('просили в застосунку');
  await expect(page).not.toHaveURL(/code=/);
  await dialog.getByRole('button', { name: 'Зрозуміло' }).click();
  await expect(dialog).toBeHidden();
});

test('використане посилання з листа — пояснення замість мовчання, адреса чиста', async ({ page }) => {
  await mockFamily(page, 'parent');
  const err = 'error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired';
  await page.goto(`/?${err}#${err}&sb=`);
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('вже використане або застаріло');
  await expect(page).not.toHaveURL(/error/);
  // Дотик до краю самого вікна його не закриває, а повз вікно — закриває (у ньому немає поля введення).
  await dialog.click({ position: { x: 6, y: 6 } });
  await expect(dialog).toBeVisible();
  await page.mouse.click(3, 3);
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('navigation').first()).toBeVisible();
});

test('редактор розкладу: заповнити, перевірка помилок, збереження на сервер', async ({ page }) => {
  await mockFamily(page, 'parent', false, { timetable: false });
  await page.goto('/');
  await page.getByRole('button', { name: /Заповнити розклад/ }).click();
  const heading = page.getByRole('heading', { name: /Розклад · Стас/ });
  await expect(heading).toBeVisible();
  const save = page.getByRole('button', { name: 'Зберегти' });
  await expect(save).toBeDisabled();

  // Понеділок: свій предмет, потім предмет зі списку, факультатив і перестановка.
  await page.getByRole('button', { name: '+ Свій предмет' }).click();
  await page.getByRole('dialog').locator('input').fill('Робототехніка');
  await page.getByRole('button', { name: 'Готово' }).click();
  await page.getByRole('button', { name: '+ Урок' }).click();
  await page.getByRole('option', { name: /Математика/ }).first().click();
  await page.locator('.ed-list .opt input').nth(1).check();
  await page.getByRole('button', { name: 'Перемістити 2 урок вище' }).click();

  // Заняття: шаблон, день, час і що взяти; без дня — помилка.
  await page.getByRole('tab', { name: 'Заняття' }).click();
  await page.getByRole('button', { name: /Шахи/ }).click();
  await expect(page.locator('.ed-err')).toContainText('Шахи: обери хоча б один день');
  await page.getByRole('group', { name: 'Заняття 1: дні' }).getByRole('button', { name: 'Ср' }).click();
  await page.getByLabel('Заняття 1: початок').fill('15:00');
  await page.getByLabel('Заняття 1: кінець').fill('16:00');
  await page.getByLabel('Заняття 1: що взяти').fill('блокнот');

  // Дзвінки: помилка блокує збереження, виправлення — знімає.
  await page.getByRole('tab', { name: 'Дзвінки' }).click();
  await page.getByLabel('1 урок: початок').fill('08:00');
  await page.getByLabel('1 урок: кінець').fill('07:50');
  await expect(page.locator('.ed-err')).toContainText('1 урок: кінець має бути пізніше за початок');
  await expect(save).toBeDisabled();
  await page.getByLabel('1 урок: кінець').fill('08:45');
  await expect(page.locator('.ed-err')).toHaveCount(0);

  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    const r = await new AxeBuilder({ page }).include('.editor').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(r.violations.map((v) => `${scheme} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
  }

  const post = page.waitForRequest((r) => r.method() === 'POST' && r.url().includes('school_timetables'));
  await save.click();
  const body = (await post).postDataJSON();
  expect(body).toMatchObject({
    child_id: 'k1',
    family_id: 'f1',
    week: [[{ s: 'Математика', o: true }, { s: 'Робототехніка' }], [], [], [], []],
    holidays: [],
    activities: [{ t: 'Шахи', e: '♟️', d: [3], a: '15:00', b: '16:00', p: null, n: 'блокнот' }],
  });
  expect(body.bells[0]).toEqual(['8:00', '8:45']);
  expect(body.bells).toHaveLength(7);
  await expect(heading).toHaveCount(0);
});

test('редактор розкладу: незбережені зміни не губляться без підтвердження', async ({ page }) => {
  await mockFamily(page, 'child', false, { timetable: false });
  await page.goto('/');
  await page.getByRole('button', { name: /Заповнити розклад/ }).click();
  await page.getByRole('button', { name: '+ Свій предмет' }).click();
  await page.getByRole('dialog').locator('input').fill('Шахи');
  await page.getByRole('button', { name: 'Готово' }).click();
  await page.getByRole('button', { name: 'Скасувати' }).click();
  await expect(page.getByRole('dialog')).toContainText('Скинути незбережені зміни');
  await page.getByRole('dialog').getByRole('button', { name: 'Скасувати' }).click();
  await expect(page.getByRole('button', { name: /Шахи/ })).toBeVisible();
});

test('редактор розкладу: чужа зміна під час редагування — питає, чи записати поверх', async ({ page }) => {
  await mockFamily(page, 'parent');
  const v1 = '2026-09-21T10:00:00.123456+00:00';
  const writes: { method: string; url: string }[] = [];
  await page.route(`https://${REF}.supabase.co/rest/v1/school_timetables**`, (r) => {
    const m = r.request().method();
    if (m === 'GET') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ ...TIMETABLE, updated_at: v1 }]) });
    writes.push({ method: m, url: r.request().url() });
    // PATCH з умовою updated_at=v1 не зачепив рядка: його вже змінили деінде.
    return r.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.goto('/');
  await page.getByRole('button', { name: /Редагувати розклад/ }).click();
  await page.getByRole('button', { name: 'Прибрати 1 урок' }).click();
  await page.getByRole('button', { name: 'Зберегти' }).click();
  await expect(page.getByRole('dialog')).toContainText('Розклад уже змінили на іншому пристрої');
  expect(writes[0]?.method).toBe('PATCH');
  expect(decodeURIComponent(writes[0]!.url)).toContain(`updated_at=eq.${v1}`);
  await page.getByRole('dialog').getByRole('button', { name: 'Записати мою' }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]?.method).toBe('POST');
  await expect(page.getByRole('heading', { name: /Розклад · Стас/ })).toHaveCount(0);
});

test('домашку від батьків дитина не видаляє — кнопки «✕» немає', async ({ page }) => {
  await mockFamily(page, 'child');
  await page.route(`https://${REF}.supabase.co/rest/v1/school_homework**`, (r) => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify([
      { id: 'h1', child_id: 'k1', subject: 'Інформатика', due: today, text: 'Від тата', done: false, created_by: 'p1' },
      { id: 'h2', child_id: 'k1', subject: 'Математика', due: today, text: 'Своя', done: false, created_by: 'k1' },
    ]),
  }));
  await page.goto('/#hw');
  await expect(page.locator('#hwl li')).toHaveCount(2);
  await expect(page.locator('#hwl li', { hasText: 'Від тата' }).getByRole('button', { name: 'Видалити завдання' })).toHaveCount(0);
  await expect(page.locator('#hwl li', { hasText: 'Своя' }).getByRole('button', { name: 'Видалити завдання' })).toHaveCount(1);
});

/* ---------------- повітряні тривоги ---------------- */

const KYIV = { uid: 31, name: 'м. Київ', kind: 'city', oblast_uid: null, raion_uid: null };
const KYIV_OBL = { uid: 14, name: 'Київська область', kind: 'oblast', oblast_uid: null, raion_uid: null };
const IN_OBL = [
  { uid: 100, name: 'Бучанський район', kind: 'raion', oblast_uid: 14, raion_uid: null },
  { uid: 111, name: 'Боярська територіальна громада', kind: 'hromada', oblast_uid: 14, raion_uid: 100 },
  { uid: 112, name: 'Бучанська територіальна громада', kind: 'hromada', oblast_uid: 14, raion_uid: 100 },
];

/** Тривоги поверх mockFamily: місце сім'ї, довідник і стан; PATCH school_families змінює місце. */
async function mockAlerts(page: Page, start: { uid: number | null; status: 'A' | 'P' | 'N' | null }) {
  const air = { ...start }, patches: unknown[] = [];
  const json = (b: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
  await page.route(`https://${REF}.supabase.co/rest/v1/school_*`, async (r) => {
    const u = new URL(r.request().url()), p = u.pathname, q = u.searchParams;
    if (p.endsWith('/school_families')) {
      if (r.request().method() === 'PATCH') {
        const body = r.request().postDataJSON() as { alert_uid: number | null };
        patches.push(body);
        air.uid = body.alert_uid;
        air.status = null;
        return r.fulfill(json([{ id: 'f1' }]));
      }
      return r.fulfill(json({ id: 'f1', name: 'Сімʼя Тест', invite_code: 'ABC123', rates: {}, alert_uid: air.uid }));
    }
    if (p.endsWith('/school_alert_locations')) {
      const all = [KYIV, KYIV_OBL, ...IN_OBL];
      if (q.get('kind')) return r.fulfill(json([KYIV_OBL, KYIV]));
      if (q.get('oblast_uid') === 'eq.14') return r.fulfill(json(IN_OBL));
      const uid = Number(q.get('uid')?.slice(3));
      return r.fulfill(json(all.filter((l) => l.uid === uid)));
    }
    if (p.endsWith('/school_alert_state')) {
      return r.fulfill(json(air.status && Number(q.get('uid')?.slice(3)) === air.uid
        ? [{ status: air.status, since: today + 'T09:05:00', checked_at: today + 'T09:39:00' }] : []));
    }
    return r.fallback();
  });
  return { air, patches };
}

test('тривоги: плашка, батьки обирають громаду пошуком і прибирають місце', async ({ page }) => {
  await mockFamily(page, 'parent');
  const m = await mockAlerts(page, { uid: 31, status: 'A' });
  await page.goto('/');
  const bar = page.locator('.air');
  await expect(bar).toHaveClass(/on/);
  await expect(bar.getByRole('status')).toHaveText(/Повітряна тривога · м\. Київ/);
  await expect(bar).toContainText('з 9:05 · станом на 9:39. Пройдіть в укриття.');

  await page.goto('/#me');
  const card = page.getByRole('region', { name: 'Повітряні тривоги' });
  await expect(card).toContainText('м. Київ');
  await card.getByRole('button', { name: /Змінити місце/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Місце для тривог' });
  await expect(dlg.getByRole('button', { name: /^м\. Київ Тривоги оголошують окремо/ })).toBeVisible();
  // Окреме місто — першим, далі області.
  await expect(dlg.locator('.rg-o').first()).toContainText('м. Київ');
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    const r = await new AxeBuilder({ page }).include('dialog').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(r.violations.map((v) => `${scheme} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
  }
  await dlg.getByRole('button', { name: 'Київська область', exact: true }).click();
  const area = page.getByRole('dialog', { name: 'Київська область' });
  await expect(area.getByRole('button', { name: /Уся область/ })).toBeVisible();
  {
    const r = await new AxeBuilder({ page }).include('dialog').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
  }
  await area.getByRole('searchbox', { name: 'Пошук громади чи району' }).fill('боярськ');
  await expect(area.locator('.rg-o.hrom')).toHaveCount(1);
  await expect(area.getByRole('button', { name: /^Бучанський район Увесь район/ })).toBeVisible();
  await area.getByRole('button', { name: 'Боярська громада', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(m.patches).toEqual([{ alert_uid: 111 }]);
  await expect(card).toContainText('Боярська територіальна громада');
  await expect(page.locator('.air')).toHaveCount(0);

  await card.getByRole('button', { name: 'Прибрати місце' }).click();
  await page.getByRole('button', { name: 'Прибрати', exact: true }).click();
  await expect(card).toContainText('Місце не обрано');
  expect(m.patches).toEqual([{ alert_uid: 111 }, { alert_uid: null }]);
});

test('тривоги: дитина бачить «частково» й місце, але не змінює', async ({ page }) => {
  await mockFamily(page, 'child');
  await mockAlerts(page, { uid: 31, status: 'P' });
  await page.goto('/#me');
  const bar = page.locator('.air');
  await expect(bar).not.toHaveClass(/on/);
  await expect(bar).toContainText('Тривога в частині: м. Київ');
  await expect(bar).not.toContainText('укриття');
  const card = page.getByRole('region', { name: 'Повітряні тривоги' });
  await expect(card).toContainText('м. Київ');
  await expect(card.getByRole('button')).toHaveCount(0);
});

test('тривоги: стан оновлюється щохвилини без перезавантаження', async ({ page }) => {
  await mockFamily(page, 'parent');
  const m = await mockAlerts(page, { uid: 31, status: 'A' });
  await page.goto('/');
  await expect(page.locator('.air.on')).toBeVisible();
  m.air.status = 'N';
  await page.clock.runFor(61_000);
  await expect(page.locator('.air')).toHaveCount(0);
});
