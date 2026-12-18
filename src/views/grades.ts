import { html, nothing, type TemplateResult } from 'lit-html';
import { classMap } from 'lit-html/directives/class-map.js';
import { styleMap } from 'lit-html/directives/style-map.js';
import { alertLocations, deleteAccount, enter, errText, loadFamily, mutate, sb, setAlertRegion, signOut } from '../api';
import { DELETE_CONFIRM_WORD, deletionWarnings, isDeleteConfirmed } from '../features/account';
import { subjEmoji } from '../data/schedule';
import {
  AVATARS, MAX_PRICE, PAPERS, QUIZ_PAID_PER_DAY, STARS_PER_DAY, THEMES, XP_PER_LEVEL, paperFor, autoRewards, bestTenRun, byTime, challengeHits, currentRun, PASS, gradeColor, gradeLabel, gradeValue, isScored, rateOf, levelOf, payoutsByMonth, totals, xpOf,
  type Grade, type Homework,
} from '../features/rewards';
import { emo } from '../lib/emoji';
import { addDays, fmtDay, iso, mondayOf, nextLessonDate } from '../lib/time';
import { set, state, store } from '../state';
import { boom } from '../ui/confetti';
import { alert, confirm, prompt } from '../ui/dialog';
import { toast } from '../ui/toast';
import { dateLabel, pickDate, pickSubject, subjLabel } from '../ui/pickers';
import { closePop, openPop } from '../ui/popover';
import { applyPaper } from '../ui/theme';
import { installApp, togglePush } from '../pwa';
import { alertCard, pickRegion } from './air';

export { editScheduleButton, needsSchedule, noSchedule, scheduleEditor } from './editor';

const uah = (v: number) => (v > 0 ? '+' : '') + v + ' ₴';
const tone = (v: number) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
const REDIRECT = () => location.origin + location.pathname;

/** Виконує запит і перезавантажує дані; помилку показує в діалозі. */
async function run(p: PromiseLike<{ error: unknown }>, after?: () => void): Promise<boolean> {
  const { error } = await p;
  if (error) { toast(errText(error), 'err'); return false; }
  after?.();
  await loadFamily().catch(() => undefined);
  return true;
}

/* ---------------- похідні дані ---------------- */
function derive() {
  const kid = state.kid;
  const G = state.grades.filter((g) => g.child_id === kid);
  const A = G.filter((g) => g.status === 'approved');
  const pend = G.filter((g) => g.status === 'pending');
  const L = state.ledger.filter((l) => l.child_id === kid);
  const CH = state.challenges.filter((c) => c.child_id === kid);
  const auto = autoRewards(A, CH, state.streak);
  const today = iso(state.now);
  const t = totals(A, L, auto, state.rates, today, iso(mondayOf(state.now)));
  const xp = xpOf(A);
  return { G, A, pend, L, CH, auto, t, xp, lv: levelOf(xp), run: currentRun(A, state.streak), today };
}
type D = ReturnType<typeof derive>;
const me = () => state.members.find((m) => m.user_id === state.me?.id);
const kidMember = () => state.members.find((m) => m.user_id === state.kid);

/* ---------------- профіль зверху ---------------- */
export function profileBar(): TemplateResult | typeof nothing {
  if (state.view !== 'main' || !state.me) return nothing;
  const d = derive(), m = me(), par = state.role === 'parent';
  const hw = state.homework.filter((h) => h.child_id === state.kid && !h.done);
  const late = hw.filter((h) => h.due < d.today).length;
  const pend = state.grades.filter((g) => g.status === 'pending' && (par || g.child_id === state.me!.id)).length;
  const go = (tab: 'grades' | 'hw') => { location.hash = tab; };
  return html`<section class="prof" aria-label="Профіль">
    <button type="button" class="pa" aria-haspopup="dialog" @click=${avatarPop}>${emo(m?.avatar || (par ? '👨‍👩‍👦' : '🧒'))}<span class="sr-only">Аватар, колір і стиль</span></button>
    <div class="pn"><b>${m?.name || state.me.email}</b>
      <small>${par && state.kid ? html`${emo('👀')} ${kidMember()?.name || 'Дитина'} · ` : nothing}Рівень ${d.lv} · ${d.xp} XP</small>
      <div class="pl" role="progressbar" aria-label="Прогрес рівня" aria-valuemin="0" aria-valuemax=${XP_PER_LEVEL} aria-valuenow=${d.xp % XP_PER_LEVEL}><i style=${styleMap({ width: (d.xp % XP_PER_LEVEL) * (100 / XP_PER_LEVEL) + '%' })}></i></div></div>
    <div class="ps">
      <button type="button" class="st" @click=${() => go('grades')}>${emo('💰')}<span>${d.t.balance} ₴<small>до виплати</small></span></button>
      <button type="button" class="st" @click=${() => go('grades')}>${emo('🔥')}<span>${d.run}<small>серія</small></span></button>
      <button type="button" class=${classMap({ st: true, alert: late > 0 })} @click=${() => go('hw')}>${emo('📝')}<span>${hw.length}<small>${late ? 'є борги!' : 'домашка'}</small></span></button>
      ${pend ? html`<button type="button" class="st alert" @click=${() => go('grades')}>${emo('⏳')}<span>${pend}<small>${par ? 'підтвердити' : 'чекає'}</small></span></button>` : nothing}
    </div>
  </section>`;
}

export function laneLabel(): unknown {
  const k = kidMember();
  if (state.view === 'main' && k?.goal_amount) return emo(`🎯 ${k.goal_title || 'Мрія'}: ${Math.max(0, derive().t.balance)} / ${k.goal_amount} ₴`);
  return emo('⚡ Електробайк мрії');
}

/* ---------------- аватар / колір / папір ---------------- */
function avatarPop(e: Event) {
  const lv = state.role === 'parent' ? 99 : levelOf(xpOf(state.grades.filter((g) => g.child_id === state.me?.id && g.status === 'approved')));
  const upd = async (patch: { avatar?: string; theme?: string }) => {
    closePop();
    await run(sb.from('school_members').update(patch).eq('family_id', state.family!.id).eq('user_id', state.me!.id));
  };
  const pickPaper = (k: string) => {
    store.set('paper', k);
    applyPaper(k);
    closePop();
  };
  openPop(e.currentTarget as HTMLElement, () => {
    const cur = me(), paper = paperFor(store.get('paper'), lv);
    return html`<h3 class="h6">Аватар${state.role === 'child' ? ` · рівень ${lv}` : ''}</h3>
      <div class="avg">${AVATARS.map(([a, l]) => html`<button type="button" ?disabled=${l > lv} aria-pressed=${cur?.avatar === a} aria-label=${l > lv ? `Відкриється на рівні ${l}` : 'Вибрати аватар'} data-l=${'🔒' + l} class=${classMap({ on: cur?.avatar === a })} @click=${() => upd({ avatar: a })}>${emo(a)}</button>`)}</div>
      <h3 class="h6">Колір сайту</h3>
      <div class="avg">${THEMES.map(([c, l]) => html`<button type="button" class=${classMap({ sw: true, on: cur?.theme === c })} ?disabled=${l > lv} aria-pressed=${cur?.theme === c} aria-label=${l > lv ? `Колір відкриється на рівні ${l}` : `Колір ${c}`} data-l=${'🔒' + l} style=${styleMap({ background: c })} @click=${() => upd({ theme: c })}></button>`)}</div>
      <h3 class="h6">Папір</h3>
      <div class="avg pps">${PAPERS.map(([k, t, l]) => html`<button type="button" class=${classMap({ pp: true, on: paper === k })} data-p=${k} ?disabled=${l > lv} aria-pressed=${paper === k} aria-label=${l > lv ? `Папір «${t}» відкриється на рівні ${l}` : `Папір «${t}»`} data-l=${'🔒' + l} @click=${() => pickPaper(k)}><span>${t}</span></button>`)}</div>`;
  }, 'Аватар, колір і папір');
}

/* ---------------- вхід / сім'я ---------------- */
function authView(): TemplateResult {
  const msg = state.authMsg;
  const email = () => (document.getElementById('gEmail') as HTMLInputElement).value.trim();
  const pass = () => (document.getElementById('gPass') as HTMLInputElement).value;
  const login = async (e: Event) => {
    e.preventDefault();
    const { error } = await sb.auth.signInWithPassword({ email: email(), password: pass() });
    if (error) set({ authMsg: { text: /invalid/i.test(error.message) ? 'Невірна пошта або пароль' : /confirm/i.test(error.message) ? 'Підтверди пошту — лист уже надіслано' : error.message } });
  };
  const signup = async () => {
    const f = document.getElementById('gMail') as HTMLFormElement;
    if (!f.reportValidity()) return;
    // Новий акаунт — від 8 символів і не з бази злитих паролів (вхід зі старим паролем від 6 працює й далі).
    const bad = await import('../lib/pwned').then((m) => m.newPasswordProblem(pass()));
    if (bad) return set({ authMsg: { text: bad } });
    const { data, error } = await sb.auth.signUp({ email: email(), password: pass(), options: { emailRedirectTo: REDIRECT() } });
    if (error) return set({ authMsg: { text: error.message } });
    if (!data.session) set({ authMsg: { text: 'Готово! Перевір пошту й натисни посилання для підтвердження 📬', ok: true } });
  };
  const google = async () => {
    const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: REDIRECT(), queryParams: { prompt: 'select_account' } } });
    if (error) set({ authMsg: { text: error.message } });
  };
  return html`<p class="lead">Увійди, щоб записувати оцінки й отримувати нагороди.</p>
    <button type="button" class="wide" @click=${google}><svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg> Увійти через Google</button>
    <div class="or">або поштою</div>
    <form class="form" id="gMail" @submit=${login}>
      <label class="sr-only" for="gEmail">Пошта</label><input type="email" id="gEmail" placeholder="пошта" required autocomplete="email">
      <label class="sr-only" for="gPass">Пароль</label><input type="password" id="gPass" placeholder="пароль" minlength="6" required autocomplete="current-password">
      <button>Увійти</button><button type="button" @click=${signup}>Зареєструватися</button>
    </form>
    <p class="legal"><button type="button" class="linkish" @click=${() => void import('./password').then((m) => m.forgotPassword(email()))}>Забули пароль?</button></p>
    ${msg ? html`<p class=${classMap({ msg: true, pos: !!msg.ok, neg: !msg.ok })} role="status">${emo(msg.text)}</p>` : nothing}
    <p class="legal"><a href="privacy.html" target="_blank" rel="noopener">Політика конфіденційності</a></p>`;
}

function joinView(): TemplateResult {
  const name = () => (document.getElementById('jName') as HTMLInputElement).value.trim();
  /** Без імені в сім'ї видно лише пошту — тож ім'я обов'язкове (як в Android). */
  const named = (): boolean => {
    if (name()) return true;
    set({ authMsg: { text: 'Напиши своє ім’я' } });
    (document.getElementById('jName') as HTMLInputElement).focus();
    return false;
  };
  const create = async () => {
    if (!named()) return;
    const { error } = await sb.rpc('school_create_family', { p_name: 'Сім’я ' + name(), p_parent_name: name() });
    if (error) return set({ authMsg: { text: error.message } });
    await enter();
  };
  const join = async () => {
    const code = (document.getElementById('jCode') as HTMLInputElement).value.trim();
    if (!named()) return;
    if (!code) return set({ authMsg: { text: 'Введи код' } });
    // Невірний код сервер повертає як null (не помилкою) — так він рахує невдалі спроби; забагато спроб — помилка з текстом.
    const { data, error } = await sb.rpc('school_join_family', { p_code: code, p_name: name() });
    if (error) return set({ authMsg: { text: /Невірний/.test(error.message) ? 'Невірний код' : error.message } });
    if (!data) return set({ authMsg: { text: 'Невірний код' } });
    await enter();
  };
  return html`<p class="lead">Ти ще не в сім'ї. Батьки створюють сім'ю, дитина приєднується за кодом.</p>
    <div class="form"><label class="sr-only" for="jName">Ім'я</label><input id="jName" placeholder="Твоє ім'я" maxlength="40" required autocomplete="given-name" .value=${state.me?.fullName ?? ''}></div>
    <div class="form"><button type="button" @click=${create}>${emo('👨‍👩‍👦 Я батько/мати — створити сім’ю')}</button></div>
    <div class="form"><label class="sr-only" for="jCode">Код запрошення</label><input id="jCode" placeholder="Код запрошення" maxlength="10" autocapitalize="characters"><button type="button" @click=${join}>${emo('🔑 Приєднатися')}</button></div>
    ${state.authMsg ? html`<p class="msg neg" role="status">${state.authMsg.text}</p>` : nothing}`;
}

/* ---------------- головна ---------------- */
async function addGrade(g: number, e: MouseEvent) {
  if (g >= 10) boom(e.clientX, e.clientY, g === 12 ? 150 : 70);
  await quickGrade(g, state.form.subject, state.form.date || iso(new Date()));
}
/** Оцінка поточній дитині (з форми або з Command Palette). */
export async function quickGrade(g: number, subject: string, date: string): Promise<boolean> {
  if (!state.kid || state.view !== 'main') return false;
  const par = state.role === 'parent';
  await mutate({ t: 'school_grades', kind: 'insert', row: {
    id: crypto.randomUUID(), family_id: state.family!.id, child_id: state.kid, subject, grade: g,
    date, created_at: new Date().toISOString(),
    status: par ? 'approved' : 'pending', amount: par ? rateOf(g, state.rates) : null,
  } });
  return true;
}
const approve = (x: Grade, e: MouseEvent) => run(sb.from('school_grades').update({ status: 'approved', amount: rateOf(x.grade, state.rates) }).eq('id', x.id), () => x.grade >= 10 && boom(e.clientX, e.clientY, 80));
const unapprove = async (x: Grade) => (await confirm('Скасувати підтвердження? Оцінка знову стане «чекає».')) && run(sb.from('school_grades').update({ status: 'pending', amount: null }).eq('id', x.id));
const del = async (table: 'school_grades' | 'school_ledger' | 'school_homework' | 'school_challenges', id: string, q = 'Видалити запис?') => (await confirm(q)) && run(sb.from(table).delete().eq('id', id));

function summary(d: D): TemplateResult {
  const cell = (l: string, v: number) => html`<div><small>${l}</small><b class=${tone(v)}>${uah(v)}</b></div>`;
  return html`<div class="sum">${cell('Сьогодні', d.t.today)}${cell('Цей тиждень', d.t.week)}${cell('Цей місяць', d.t.month)}${cell('До виплати', d.t.balance)}</div>`;
}

function progress(d: D): TemplateResult {
  const wA = d.A.filter((g) => g.date >= iso(mondayOf(state.now)));
  const best = bestTenRun(d.A);
  const badges: [string, boolean][] = [['🎯 Перша оцінка', d.A.length > 0], ['👑 Перша 12', d.A.some((g) => g.grade === 12)], ['🔥 3 десятки поспіль', best >= 3], ['🚀 5 поспіль ≥10', best >= 5], ['📚 20 оцінок', d.A.length >= 20], ['💯 50 оцінок', d.A.length >= 50], ['💰 Заробив 1000 ₴', d.t.earned >= 1000], ['🌈 Тиждень без мінусів', wA.length >= 3 && wA.every((g) => gradeValue(g, state.rates) >= 0)]];
  return html`<div class="lvl">Рівень ${d.lv} · ${d.xp} XP <small>(ще ${XP_PER_LEVEL - (d.xp % XP_PER_LEVEL)} до наступного)</small>
      <div class="bar" role="progressbar" aria-label="Прогрес рівня" aria-valuemin="0" aria-valuemax=${XP_PER_LEVEL} aria-valuenow=${d.xp % XP_PER_LEVEL}><i style=${styleMap({ width: (d.xp % XP_PER_LEVEL) * 2 + '%' })}></i></div></div>
    ${road(d.lv)}
    <ul class="badges" aria-label="Досягнення">${badges.map(([t, ok]) => html`<li class=${classMap({ bd: true, got: ok })}>${emo(t)}<span class="sr-only">${ok ? ' — отримано' : ' — ще ні'}</span></li>`)}</ul>`;
}

function road(lv: number): TemplateResult {
  const byLv = new Map<number, TemplateResult>();
  // Як в Android: на рівні спершу папір, потім аватар, потім колір.
  for (const [k, t, l] of PAPERS) if (!byLv.has(l)) byLv.set(l, html`<div class="rsw pp" data-p=${k} role="img" aria-label=${`Папір «${t}»`}></div>`);
  for (const [a, l] of AVATARS) if (!byLv.has(l)) byLv.set(l, html`<div class="ri">${emo(a)}</div>`);
  for (const [c, l] of THEMES) if (!byLv.has(l)) byLv.set(l, html`<div class="rsw" style=${styleMap({ background: c })}></div>`);
  const levels = [...byLv.keys()].filter((l) => l > 1).sort((a, b) => a - b), next = levels.find((l) => l > lv);
  return html`<ol class="road" aria-label="Шлях нагород" tabindex="0">${levels.map((l) => html`<li class=${classMap({ rs: true, got: l <= lv, lock: l > lv, next: l === next })}>${byLv.get(l)}<b>Рівень ${l}</b><small>${l <= lv ? 'відкрито' : (l - 1) * XP_PER_LEVEL + ' XP'}</small></li>`)}</ol>`;
}

function cards(d: D): TemplateResult {
  const k = kidMember(), ga = k?.goal_amount ?? 0, bal = Math.max(0, d.t.balance), gp = ga ? Math.min(100, (bal / ga) * 100) : 0;
  const editGoal = async () => {
    const t = await prompt('На що збираєш?', k?.goal_title ?? '', 'text');
    if (t === null) return;
    const a = await prompt('Скільки коштує, ₴?', k?.goal_amount || '');
    if (a === null) return;
    await run(sb.from('school_members').update({ goal_title: t.trim().slice(0, 80), goal_amount: Math.max(0, parseInt(a) || 0) }).eq('family_id', state.family!.id).eq('user_id', state.kid!));
  };
  // порівняння місяців / рейтинг
  const mo = iso(state.now).slice(0, 7), pdt = new Date(state.now); pdt.setDate(1); pdt.setMonth(pdt.getMonth() - 1);
  const pm = iso(pdt).slice(0, 7);
  // Гроші — накопичувальні: поки місяць триває, порівнюємо з тими самими днями минулого («за 1–10»).
  const day = state.now.getDate(), monthLen = new Date(state.now.getFullYear(), state.now.getMonth() + 1, 0).getDate();
  const upTo = day < monthLen ? day : 31;
  const earnedIn = (cid: string, m: string, last = 31) => {
    const a = state.grades.filter((g) => g.child_id === cid && g.status === 'approved');
    const au = autoRewards(a, state.challenges.filter((c) => c.child_id === cid), state.streak);
    return [...a.map((g) => [g.date, gradeValue(g, state.rates)] as const), ...state.ledger.filter((l) => l.child_id === cid && l.kind === 'bonus').map((l) => [l.date, l.amount] as const), ...au.map((x) => [x.date, x.amount] as const)]
      .reduce((t, [dt, v]) => (dt.startsWith(m) && +dt.slice(8, 10) <= last ? t + v : t), 0);
  };
  const avg = (m: string) => { const a = d.A.filter((g) => isScored(g) && g.date.startsWith(m)); return a.length ? a.reduce((t, g) => t + g.grade, 0) / a.length : 0; };
  const kids = state.members.filter((x) => x.role === 'child');
  const arrow = (x: number, y: number) => (x > y ? html`<span class="pos" aria-label="краще">▲</span>` : x < y ? html`<span class="neg" aria-label="гірше">▼</span>` : nothing);
  let rank: TemplateResult;
  if (kids.length > 1) {
    const r = kids.map((c) => [c, earnedIn(c.user_id, mo)] as const).sort((a, b) => b[1] - a[1]);
    rank = html`<h3 class="h5"><span>Рейтинг місяця</span></h3><ol class="rank">${r.map(([c, v], i) => html`<li class=${classMap({ me: c.user_id === state.kid })}><span>${emo(['🥇', '🥈', '🥉'][i] ?? '·')} ${c.name || 'Дитина'}</span><span>${uah(v)}</span></li>`)}</ol>`;
  } else {
    const a1 = avg(mo), a0 = avg(pm), e1 = state.kid ? earnedIn(state.kid, mo) : 0, e0 = state.kid ? earnedIn(state.kid, pm, upTo) : 0;
    rank = html`<h3 class="h5"><span>Я проти минулого місяця</span></h3>
      <div class="kv"><span>Середній бал</span><b>${a1 ? a1.toFixed(1) : '—'} ${arrow(a1, a0)} <small>(${a0 ? a0.toFixed(1) : '—'})</small></b></div>
      <div class="kv"><span>${upTo < 31 ? `Заробив за 1–${upTo}` : 'Заробив'}</span><b>${uah(e1)} ${arrow(e1, e0)} <small>(${uah(e0)})</small></b></div>`;
  }
  const s = [...d.A].sort(byTime);
  return html`<div class="cards2">
      <section class="mini" aria-label="Ціль"><h3 class="h5"><span>Ціль</span>${state.kid ? html`<button type="button" @click=${editGoal}>змінити</button>` : nothing}</h3>
        ${ga ? html`<div class="big2">${k?.goal_title || 'Мрія'}</div><div class="msg">${bal} з ${ga} ₴ · ${gp >= 100 ? emo('🎉 можна купувати!') : `ще ${ga - bal} ₴`}</div><div class="bar"><i style=${styleMap({ width: gp + '%' })}></i></div>`
          : html`<div class="msg">Постав ціль — на що збираєш?</div>`}</section>
      <section class="mini" id="streak" aria-label="Серія"><h3 class="h5"><span>Серія</span></h3><div class="big2">${d.run} поспіль</div>
        <div class="msg">оцінки ≥ ${state.streak.min}: ще ${state.streak.len - d.run} до бонусу +${state.streak.bonus} ₴</div><div class="bar"><i style=${styleMap({ width: (d.run / state.streak.len) * 100 + '%' })}></i></div></section>
      <section class="mini" aria-label="Рейтинг">${rank}</section>
    </div>
    ${d.CH.length ? html`<section class="mini" style="margin-top:10px" aria-label="Челенджі"><h3 class="h5"><span>Челенджі</span></h3>${d.CH.map((c) => {
      const h = challengeHits(c, s).length, done = h >= c.need, over = d.today > c.end_date;
      return html`<div class=${classMap({ ch: true, done: done || over })}><span><b>${c.title}</b>
        <small>${c.subject ? html`${emo(subjEmoji(c.subject))} ${c.subject} · ` : nothing}оцінка ≥ ${c.min_grade} · ${Math.min(h, c.need)}/${c.need} · ${done ? emo('✅ виконано!') : over ? emo('⌛ час вийшов') : 'до ' + fmtDay(c.end_date)}</small>
        <div class="bar"><i style=${styleMap({ width: Math.min(100, (h / c.need) * 100) + '%', background: done ? '#00866b' : 'var(--accent)' })}></i></div></span>
        <span><b class="pos">+${c.reward} ₴</b>${state.role === 'parent' ? html` <button type="button" class="x" aria-label="Видалити челендж" @click=${() => del('school_challenges', c.id, 'Видалити челендж?')}>✕</button>` : nothing}</span></div>`;
    })}</section>` : nothing}
    ${payouts(d)}`;
}

const MONTHS = ['січень', 'лютий', 'березень', 'квітень', 'травень', 'червень', 'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень'];
/** Скільки вже виплачено: усього й по місяцях. */
function payouts(d: D): TemplateResult | typeof nothing {
  const pm = payoutsByMonth(d.L);
  if (!pm.length) return nothing;
  const year = iso(state.now).slice(0, 4);
  const label = (ym: string) => {
    const n = MONTHS[+ym.slice(5, 7) - 1] ?? ym, cap = n.charAt(0).toUpperCase() + n.slice(1);
    return ym.startsWith(year) ? cap : `${cap} ${ym.slice(0, 4)}`;
  };
  return html`<section class="mini" style="margin-top:10px" aria-labelledby="paid-h"><h3 class="h5" id="paid-h"><span>${emo('💸')} Виплачено</span></h3>
    <div class="big2">${d.t.paid} ₴</div>
    ${pm.map(([m, v]) => html`<div class="kv"><span>${label(m)}</span><b>${v} ₴</b></div>`)}</section>`;
}

function gradeInput(): TemplateResult {
  const f = state.form;
  return html`<div class="form">
      <button type="button" class="pick" aria-haspopup="listbox" @click=${(e: Event) => pickSubject(e, f.subject, (s) => set((st) => { st.form.subject = s; }))}><span class="sr-only">Предмет: </span>${subjLabel(f.subject)}</button>
      <button type="button" class="pick" aria-haspopup="dialog" @click=${(e: Event) => pickDate(e, f.date, (v) => set((st) => { st.form.date = v; }), [['Вчора', iso(addDays(new Date(), -1))], ['Сьогодні', iso(new Date())]])}><span class="sr-only">Дата оцінки: </span>${dateLabel(f.date)}</button>
    </div>
    <div class="gbtn" role="group" aria-label="Поставити оцінку" style=${styleMap({ opacity: state.kid ? '1' : '.4' })}>${[...Array.from({ length: 12 }, (_, i) => 12 - i), PASS].map((g) =>
      html`<button type="button" ?disabled=${!state.kid} style=${styleMap({ background: gradeColor(g) })} aria-label=${g === PASS ? `${gradeLabel(g)} ${uah(rateOf(g, state.rates))} — зараховано` : `Оцінка ${g} ${uah(rateOf(g, state.rates))}`} @click=${(e: MouseEvent) => addGrade(g, e)}>${gradeLabel(g)} <small class="gm">${uah(rateOf(g, state.rates))}</small></button>`)}</div>`;
}

function homework(d: D): TemplateResult {
  const f = state.form, h = state.homework.filter((x) => x.child_id === state.kid);
  const todo = h.filter((x) => !x.done).sort((a, b) => (a.due < b.due ? -1 : 1));
  const done = h.filter((x) => x.done).sort((a, b) => (a.due < b.due ? 1 : -1)).slice(0, 5);
  const setSubj = (s: string) => set((st) => { st.form.hwSubject = s; st.form.hwDate = nextLessonDate(s, new Date()); });
  const add = async (e: Event) => {
    e.preventDefault();
    const inp = document.getElementById('hText') as HTMLInputElement;
    if (!state.kid || !inp.value.trim()) return;
    const text = inp.value.trim();
    inp.value = '';
    await mutate({ t: 'school_homework', kind: 'insert', row: { id: crypto.randomUUID(), family_id: state.family!.id, child_id: state.kid, subject: f.hwSubject, due: f.hwDate, text, done: false } });
  };
  const toggle = async (x: (typeof h)[number], e: MouseEvent) => {
    const v = !x.done;
    if (v) boom(e.clientX, e.clientY, 40);
    await mutate({ t: 'school_homework', kind: 'update', id: x.id, patch: { done: v } });
  };
  return html`<h3 class="h4 gap">${emo('📝')} Домашні завдання</h3>
    <form class="form" @submit=${add}>
      <button type="button" class="pick" aria-haspopup="listbox" @click=${(e: Event) => pickSubject(e, f.hwSubject, setSubj)}><span class="sr-only">Предмет домашки: </span>${subjLabel(f.hwSubject)}</button>
      <button type="button" class="pick" aria-haspopup="dialog" @click=${(e: Event) => pickDate(e, f.hwDate, (v) => set((st) => { st.form.hwDate = v; }), [['Сьогодні', iso(new Date())], ['Завтра', iso(addDays(new Date(), 1))]])}><span class="sr-only">На коли: </span>${dateLabel(f.hwDate)}</button>
      <label class="sr-only" for="hText">Що задали</label><input id="hText" class="grow" placeholder="Що задали?" maxlength="500" required>
      <button>Додати</button>
    </form>
    <ul id="hwl" class="hwl">${todo.length || done.length ? [...todo, ...done].map((x) => html`<li class=${classMap({ hw: true, dn: x.done, late: !x.done && x.due < d.today })}>
        <button type="button" role="checkbox" aria-checked=${x.done} aria-label=${`Виконано: ${x.subject}`} class=${classMap({ cb: true, on: x.done })} @click=${(e: MouseEvent) => toggle(x, e)}></button>
        <span class="t2">${emo(subjEmoji(x.subject))} <b>${x.subject}</b> — ${x.text}<small>${!x.done && x.due < d.today ? emo('⚠️ протерміновано · ') : nothing}на ${fmtDay(x.due)}</small></span>
        ${canDeleteHw(x) ? html`<button type="button" class="x" aria-label="Видалити завдання" @click=${() => del('school_homework', x.id, 'Видалити завдання?')}>✕</button>` : nothing}</li>`)
      : html`<li class="msg">${emo('Домашки немає 🎉')}</li>`}</ul>`;
}

function chart(d: D): TemplateResult {
  const by = new Map<string, number[]>();
  for (const g of d.A.filter(isScored)) by.set(g.subject, [...(by.get(g.subject) ?? []), g.grade]);
  const rows = [...by].map(([k, v]) => [k, v.reduce((a, b) => a + b, 0) / v.length, v.length] as const).sort((a, b) => b[1] - a[1]);
  return html`<h3 class="h4 gap">${emo('📈')} Середній бал за предметами</h3>
    ${rows.length ? html`<table class="chart"><caption class="sr-only">Середній бал за предметами (шкала 1–12)</caption>
      <thead class="sr-only"><tr><th>Предмет</th><th>Графік</th><th>Середній бал</th></tr></thead>
      <tbody>${rows.map(([k, a, n]) => html`<tr title=${`${k}: ${a.toFixed(1)} (оцінок: ${n})`}><th scope="row">${emo(subjEmoji(k))} ${k}</th>
        <td aria-hidden="true"><span class="tr"><i style=${styleMap({ width: (a / 12) * 100 + '%', background: gradeColor(Math.round(a)) })}></i></span></td><td><b>${a.toFixed(1)}</b></td></tr>`)}</tbody></table>`
      : html`<p class="msg">Графік з’явиться після перших підтверджених оцінок.</p>`}`;
}

function parentTools(d: D, part: 'money' | 'settings'): TemplateResult | typeof nothing {
  if (state.role !== 'parent') return nothing;
  const f = state.form;
  const val = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
  const bonus = async (e: Event) => {
    e.preventDefault();
    const n = parseInt(val('bAmt'));
    if (!n || !state.kid) return;
    await run(sb.from('school_ledger').insert({ family_id: state.family!.id, child_id: state.kid, kind: 'bonus', amount: n, note: val('bNote').trim() }), () => {
      (e.target as HTMLFormElement).reset();
      if (n > 0) boom();
    });
  };
  const pay = async () => {
    const v = await prompt('Скільки виплачено, ₴?', d.t.balance);
    const n = parseInt(v ?? '');
    if (!(n > 0) || !state.kid) return;
    await run(sb.from('school_ledger').insert({ family_id: state.family!.id, child_id: state.kid, kind: 'payout', amount: n, note: 'Виплачено' }), () => boom());
  };
  const chal = async (e: Event) => {
    e.preventDefault();
    if (!state.kid) return void alert('Спершу додайте дитину');
    const n = (id: string, d0: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, parseInt(val(id)) || d0));
    const days = n('cDays', 7, 1, 90);
    await run(sb.from('school_challenges').insert({
      family_id: state.family!.id, child_id: state.kid, title: val('cTitle').trim(), subject: f.chSubject || null,
      min_grade: n('cMin', 10, 1, 12), need: n('cNeed', 3, 1, 50), reward: n('cRew', 100, 0, 100000), end_date: iso(addDays(new Date(), days - 1)),
    }), () => { (document.getElementById('cTitle') as HTMLInputElement).value = ''; boom(); });
  };
  const saveRates = async () => {
    const price = (id: string, d0: number) => { const n = parseInt(val(id)); return Math.min(MAX_PRICE, Math.max(0, Number.isNaN(n) ? d0 : n)); };
    const r: Record<string, number> = { streak_len: parseInt(val('stLen')) || 5, streak_min: parseInt(val('stMin')) || 7, streak_bonus: Math.max(0, parseInt(val('stBon')) || 0),
      star_price: price('prStar', state.prices.star), quiz_price: price('prQuiz', state.prices.quiz) };
    document.querySelectorAll<HTMLInputElement>('[data-rate]').forEach((i) => { r[i.dataset.rate!] = parseInt(i.value) || 0; });
    if (await run(sb.from('school_families').update({ rates: r }).eq('id', state.family!.id))) toast('Збережено ✓ Новий курс діє для нових підтверджень.');
  };
  const copy = (t: string) => navigator.clipboard?.writeText(t).then(() => toast('Скопійовано: ' + t), () => toast('Не вдалося скопіювати', 'err'));
  // Без live(): сторінка перемальовується щосекунди (годинник), і live() повертав у поле збережене значення —
  // введений курс скидався, поки батьки друкували. Звичайна прив'язка оновлює поле лише коли змінився сам курс.
  if (part === 'settings') return html`<section class="side card" aria-labelledby="set-h"><h2 class="h4" id="set-h">Курс оцінок і запрошення</h2>
      <div class="rgrid">${Array.from({ length: 12 }, (_, i) => 12 - i).map((g) => html`<label><span class="n" style=${styleMap({ background: gradeColor(g) })}>${g}</span><span class="sr-only">Оцінка ${g}, гривень</span><input type="number" data-rate=${g} .value=${String(state.rates[g] ?? 0)}></label>`)}</div>
      <div class="srow">${emo('🔥')} Серія: кожні <input type="number" id="stLen" min="2" max="30" aria-label="Кількість оцінок" .value=${String(state.streak.len)}> оцінок поспіль ≥ <input type="number" id="stMin" min="1" max="12" aria-label="Мінімальна оцінка" .value=${String(state.streak.min)}> дають бонус <input type="number" id="stBon" min="0" class="w84" aria-label="Бонус у гривнях" .value=${String(state.streak.bonus)}> ₴</div>
      <div class="srow">${emo('⭐')} Зірка за поведінку <input type="number" id="prStar" min="0" max=${MAX_PRICE} class="w84" aria-label="Зірка за поведінку, гривень" .value=${String(state.prices.star)}> ₴ (до ${STARS_PER_DAY} на день)</div>
      <div class="srow">${emo('🧠')} Правильна відповідь у вікторині <input type="number" id="prQuiz" min="0" max=${MAX_PRICE} class="w84" aria-label="Правильна відповідь у вікторині, гривень" .value=${String(state.prices.quiz)}> ₴ (до ${QUIZ_PAID_PER_DAY} на день)</div>
      <button type="button" @click=${saveRates}>Зберегти курс</button>
      <p class="gap">Код для дитини: <button type="button" class="code" title="Скопіювати" @click=${() => copy(state.family!.invite_code)}>${state.family!.invite_code}</button>
        · для другого з батьків: <button type="button" class="code" title="Скопіювати" @click=${() => copy(state.parentCode)}>${state.parentCode}</button></p>
    </section>`;
  return html`<h3 class="h4 gap">${emo('🎁')} Бонус / штраф / виплата</h3>
    <form class="form" @submit=${bonus}>
      <label class="sr-only" for="bAmt">Сума</label><input type="number" id="bAmt" inputmode="numeric" placeholder="сума ₴ (мінус = штраф)" required class="w190">
      <label class="sr-only" for="bNote">За що</label><input id="bNote" placeholder="за що" maxlength="200">
      <button>${emo('🎁 Нарахувати')}</button>
      ${d.t.balance > 0 ? html`<button type="button" class="paybtn" @click=${pay}>${emo('💸 Виплатити')}</button>` : nothing}
    </form>
    <h3 class="h4 gap">${emo('🏅')} Новий челендж</h3>
    <form class="form" @submit=${chal}>
      <label class="sr-only" for="cTitle">Назва</label><input id="cTitle" class="grow" placeholder="Напр.: 3 десятки з математики" maxlength="120" required>
      <button type="button" class="pick" aria-haspopup="listbox" @click=${(e: Event) => pickSubject(e, f.chSubject, (s) => set((st) => { st.form.chSubject = s; }), true)}><span class="sr-only">Предмет челенджу: </span>${subjLabel(f.chSubject, true)}</button>
      <label>оцінка ≥ <input type="number" id="cMin" value="10" min="1" max="12" class="w64"></label>
      <label>разів <input type="number" id="cNeed" value="3" min="1" max="50" class="w64"></label>
      <label>днів <input type="number" id="cDays" value="7" min="1" max="90" class="w64"></label>
      <label>нагорода ₴ <input type="number" id="cRew" value="100" min="0" class="w90"></label>
      <button>${emo('🏅 Створити')}</button>
    </form>`;
}

/** Історія росте роками: показуємо порціями, решта — за кнопкою «Показати ще» (як в Android). */
const HIST_PAGE = 50;
let histShown = HIST_PAGE;

function history(d: D): TemplateResult {
  const par = state.role === 'parent';
  type Row = { key: string; date: string; created_at: string; t: TemplateResult };
  const rows: Row[] = [
    ...d.G.map((x): Row => ({ key: x.id, date: x.date, created_at: x.created_at, t: x.status === 'pending'
      ? html`<li class="gi wait"><span class="g" style=${styleMap({ '--lv': gradeColor(x.grade) })}>${gradeLabel(x.grade)}</span><span>${emo(subjEmoji(x.subject))} ${x.subject}<small>${fmtDay(x.date)} · ${emo('⏳')} чекає підтвердження батьків</small></span><b class="muted">${uah(rateOf(x.grade, state.rates))}</b>
          ${par ? html`<span class="acts2"><button type="button" class="ok" aria-label="Підтвердити" @click=${(e: MouseEvent) => approve(x, e)}>✓</button><button type="button" class="x" aria-label="Відхилити" @click=${() => del('school_grades', x.id)}>✕</button></span>`
            : html`<button type="button" class="x" aria-label="Видалити" @click=${() => del('school_grades', x.id)}>✕</button>`}</li>`
      : html`<li class="gi"><span class="g" style=${styleMap({ '--lv': gradeColor(x.grade) })}>${gradeLabel(x.grade)}</span><span>${emo(subjEmoji(x.subject))} ${x.subject}<small>${fmtDay(x.date)} · ${emo('✅')} підтверджено</small></span><b class=${tone(gradeValue(x, state.rates))}>${uah(gradeValue(x, state.rates))}</b>
          ${par ? html`<button type="button" class="x" aria-label="Скасувати підтвердження" @click=${() => unapprove(x)}>↺</button>` : html`<span></span>`}</li>` })),
    ...d.L.map((x): Row => {
      const b = x.kind === 'bonus', icon = x.src === 'star' ? '⭐' : x.src === 'quiz' ? '🧠' : b ? (x.amount >= 0 ? '🎁' : '⚠️') : '💸';
      return { key: x.id, date: x.date, created_at: x.created_at, t: html`<li class="gi"><span class=${classMap({ g: true, gb: b, gp: !b })}>${emo(icon)}</span><span>${x.note || (b ? 'Бонус' : 'Виплачено')}<small>${fmtDay(x.date)}</small></span><b class=${b ? tone(x.amount) : ''}>${b ? uah(x.amount) : '−' + x.amount + ' ₴'}</b>
        ${par ? html`<button type="button" class="x" aria-label="Видалити" @click=${() => del('school_ledger', x.id)}>✕</button>` : html`<span></span>`}</li>` };
    }),
    ...d.auto.map((x): Row => ({ key: x.id, date: x.date, created_at: x.created_at, t: html`<li class="gi"><span class="g gv">${emo(x.icon)}</span><span>${x.note}<small>${fmtDay(x.date)} · нараховано автоматично</small></span><b class="pos">${uah(x.amount)}</b><span></span></li>` })),
  ].sort((a, b) => -byTime(a, b));
  const more = rows.length - histShown;
  return html`<ul class="gl" id="gl" aria-label="Історія" tabindex="0">${rows.length ? rows.slice(0, histShown).map((r) => r.t) : html`<li class="msg">${emo('Ще немає оцінок — натисни на цифру вище 👆')}</li>`}
    ${more > 0 ? html`<li class="more"><button type="button" class="wide" @click=${() => { histShown += HIST_PAGE; set({}); }}>Показати ще (${more})</button></li>` : nothing}</ul>
    <p class="rates">Курс: ${Object.entries(state.rates).sort((a, b) => Number(b[0]) - Number(a[0])).map(([g, v]) => `${g} → ${uah(v)}`).join(' · ')}</p>`;
}

function kidTabs(): TemplateResult | typeof nothing {
  if (state.role !== 'parent') return nothing;
  const kids = state.members.filter((m) => m.role === 'child');
  return html`<div class="tabs" role="tablist" aria-label="Діти">${kids.length ? kids.map((k) =>
      html`<button type="button" role="tab" aria-selected=${k.user_id === state.kid} class=${classMap({ on: k.user_id === state.kid })} @click=${() => set({ kid: k.user_id })}>${emo(k.avatar || '🧒')} ${k.name || 'Дитина'}${state.present.includes(k.user_id) ? html`<i class="live" title="Зараз онлайн"></i><span class="sr-only">, онлайн</span>` : nothing}</button>`)
      : nothing}</div>${kids.length ? nothing : inviteCard()}`;
}

function inviteCard(): TemplateResult {
  const code = state.family?.invite_code ?? '';
  const text = `Приєднуйся до нашого розкладу: ${location.origin + location.pathname} — увійди й введи код ${code}`;
  const share = async () => {
    if (navigator.share) { try { await navigator.share({ title: 'Дванадцятка', text }); return; } catch { return; } }
    await navigator.clipboard?.writeText(text);
    toast('Запрошення скопійовано — надішли його дитині');
  };
  return html`<section class="empty invite" aria-labelledby="inv-h">
    <div class="empty-ic">${emo('👋')}</div>
    <h2 id="inv-h" class="me-name">Запросіть дитину</h2>
    <ol class="steps"><li>Дитина відкриває сайт і входить через Google або пошту</li><li>Вводить код <b class="code">${code}</b></li><li>Оцінки дитини зʼявляться тут для підтвердження ✓</li></ol>
    <button type="button" class="pri-btn" @click=${share}>${emo('📨 Надіслати запрошення')}</button>
  </section>`;
}

/** Короткий онбординг для дитини — показується один раз. */
function childIntro(): TemplateResult | typeof nothing {
  if (state.role !== 'child' || store.get('intro') === '1') return nothing;
  const close = () => { store.set('intro', '1'); set({}); };
  return html`<section class="side card intro" aria-labelledby="intro-h">
    <h2 class="h4" id="intro-h">Як це працює</h2>
    <ol class="steps">
      <li>${emo('➕')} Отримав оцінку — постав її тут</li>
      <li>${emo('✅')} Батьки підтверджують — і гроші йдуть у скарбничку</li>
      <li>${emo('🔥')} Серії й ${emo('🏅')} челенджі дають бонуси</li>
      <li>${emo('🎯')} Постав ціль — і дивись, скільки лишилось до мрії</li>
    </ol>
    <button type="button" class="pri-btn" @click=${close}>Зрозуміло, поїхали!</button>
  </section>`;
}

/** Не залогінений / без сім'ї / завантаження — однаковий екран для всіх вкладок, що потребують входу. */
function gate(title: string): TemplateResult | null {
  if (state.view === 'main') return null;
  const body = state.view === 'auth' ? authView() : state.view === 'join' ? joinView()
    : state.view === 'offline' ? html`<div class="empty"><div class="empty-ic">${emo('📡')}</div><p class="msg neg" role="alert">${state.authMsg?.text ?? 'Немає зʼєднання'}</p>
        <button type="button" @click=${() => { set({ view: 'loading', authMsg: null }); void enter().catch((e) => set({ view: 'offline', authMsg: { text: errText(e) } })); }}>Спробувати ще раз</button></div>`
    : html`<div aria-busy="true" aria-label="Завантаження"><div class="sk sk-l"></div><div class="sk sk-b"></div><div class="sk sk-l short"></div></div>`;
  return html`<section class="side card" aria-labelledby="gate-h"><h2 class="h4" id="gate-h">${emo(title)}</h2>${body}</section>`;
}

export function tabGrades(): TemplateResult {
  const g = gate('Оцінки та нагороди');
  if (g) return g;
  const d = derive();
  return html`${kidTabs()}${childIntro()}
    <section class="side card" aria-labelledby="add-h"><h2 class="h4" id="add-h">Додати оцінку ${d.pend.length ? html`<span class="pend">· ${emo('⏳')} ${d.pend.length} чекає підтвердження</span>` : nothing}</h2>${gradeInput()}</section>
    <section class="side card" aria-label="Гроші">${summary(d)}${cards(d)}${parentTools(d, 'money')}</section>
    <section class="side card" aria-labelledby="hist-h"><h2 class="h4" id="hist-h">Історія</h2>${history(d)}</section>
    <section class="side card">${chart(d)}</section>`;
}

export function tabHomework(): TemplateResult {
  const g = gate('Домашні завдання');
  if (g) return g;
  return html`${kidTabs()}<section class="side card">${homework(derive())}</section>`;
}

export function tabProfile(): TemplateResult {
  const g = gate('Профіль');
  if (g) return g;
  const d = derive(), m = me(), par = state.role === 'parent';
  return html`<section class="side card me-card" aria-label="Профіль">
      <div class="me-head"><button type="button" class="pa big" aria-haspopup="dialog" @click=${avatarPop}>${emo(m?.avatar || (par ? '👨‍👩‍👦' : '🧒'))}<span class="sr-only">Змінити аватар, колір і стиль</span></button>
        <div><h2 class="me-name">${m?.name || state.me!.email}</h2><p class="msg">${par ? 'Батьки' : 'Учень'} · ${state.family?.name}</p>
        <div class="me-acts"><button type="button" class="pick" @click=${avatarPop}>${emo('🎨 Аватар, колір і стиль')}</button>
          <button type="button" @click=${renameMe}>${emo(m?.name ? '✏️ Ім’я' : '✏️ Вказати ім’я')}</button>
          ${par ? html`<button type="button" @click=${renameFamily}>${emo('🏠 Назва сім’ї')}</button>` : nothing}</div></div></div>
      ${kidTabs()}${progress(d)}
    </section>
    ${parentTools(d, 'settings')}
    ${alertCard(chooseRegion, clearRegion)}
    <section class="side card" aria-label="Налаштування застосунку"><div class="acts">
      <button type="button" @click=${togglePush}>${emo(state.pushOn ? '🔕 Вимкнути сповіщення' : '🔔 Сповіщення на телефон')}</button>
      ${state.canInstall ? html`<button type="button" @click=${installApp}>${emo('📱 Встановити застосунок')}</button>` : nothing}
      <button type="button" @click=${() => void import('./password').then((m) => m.changePassword())}>${emo('🔑 Змінити пароль')}</button>
      <button type="button" @click=${() => void signOut()}>Вийти</button>
      <button type="button" class="danger" @click=${askDeleteAccount}>Видалити акаунт</button>
    </div>
    <p class="legal"><a href="privacy.html" target="_blank" rel="noopener">Політика конфіденційності</a></p>
    ${state.pushMsg ? html`<p class=${classMap({ msg: true, pos: !!state.pushMsg.ok, neg: !state.pushMsg.ok })} role="status">${emo(state.pushMsg.text)}</p>` : nothing}</section>`;
}

const NAME_MAX = 40;

/** Місце для тривог — лише батьки (так само обмежує RLS). */
async function chooseRegion(): Promise<void> {
  const uid = await pickRegion(alertLocations);
  if (uid === undefined) return;
  const err = await setAlertRegion(uid);
  if (err) toast('Місце не збережено: ' + err, 'err');
  else toast(state.air?.status ? 'Місце збережено' : 'Місце збережено. Стан тривоги з’явиться протягом хвилини.');
}

async function clearRegion(): Promise<void> {
  if (!(await confirm('Прибрати місце для тривог? Плашка зникне для всієї сім’ї.', 'Прибрати'))) return;
  const err = await setAlertRegion(null);
  toast(err ? 'Не вдалося: ' + err : 'Місце прибрано', err ? 'err' : undefined);
}

/** Своє ім'я в сім'ї (RLS: лише свій рядок). */
async function renameMe(): Promise<void> {
  const v = (await prompt('Як тебе звати?', me()?.name ?? '', 'text'))?.trim().slice(0, NAME_MAX);
  if (!v || v === me()?.name) return;
  await run(sb.from('school_members').update({ name: v }).eq('family_id', state.family!.id).eq('user_id', state.me!.id), () => toast('Ім’я збережено'));
}

/** Назва сім'ї — лише батьки (так само обмежує RLS). */
async function renameFamily(): Promise<void> {
  const v = (await prompt('Назва сім’ї, наприклад «Сім’я Коваленків»', state.family?.name ?? '', 'text'))?.trim().slice(0, NAME_MAX);
  if (!v || v === state.family?.name) return;
  await run(sb.from('school_families').update({ name: v }).eq('id', state.family!.id), () => toast('Назву збережено'));
}

/** Два кроки: чесний перелік наслідків → введення слова. Безповоротно. */
async function askDeleteAccount(): Promise<void> {
  const w = deletionWarnings(state.role === 'parent', state.members, state.me!.id, state.family?.name ?? '');
  if (state.queued) w.push(`Ще не надіслані зміни з цього пристрою (${state.queued}) теж буде втрачено.`);
  if (!(await confirm('Видалити акаунт? ' + w.map((x) => '• ' + x).join(' ')))) return;
  const typed = await prompt(`Щоб підтвердити, введи слово ${DELETE_CONFIRM_WORD}`, '', 'text');
  if (typed === null) return;
  if (!isDeleteConfirmed(typed)) return void toast('Слово не збігається — акаунт не видалено', 'err');
  const err = await deleteAccount();
  if (err) toast('Акаунт не видалено: ' + err, 'err');
  else toast('Акаунт видалено. Дякуємо, що були з нами.');
}

/** Бейдж для нижньої навігації: скільки дій чекає. */
export function navBadges(): { grades: number; hw: number } {
  if (state.view !== 'main') return { grades: 0, hw: 0 };
  const today = iso(state.now);
  return {
    grades: state.grades.filter((g) => g.status === 'pending' && (state.role === 'parent' || g.child_id === state.me?.id)).length,
    hw: state.homework.filter((h) => h.child_id === state.kid && !h.done && h.due <= iso(addDays(new Date(today + 'T12:00'), 1))).length,
  };
}

/** Як hw_del у базі: батьки — будь-яку; дитина — лише свою (або стару без автора). */
const canDeleteHw = (x: Homework): boolean => state.role === 'parent' || !x.created_by || x.created_by === state.me?.id;
