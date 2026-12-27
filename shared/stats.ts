/**
 * Estatísticas de leitura. O app usa este módulo offline e o servidor usa o mesmo
 * para perfis, conquistas e retrospectivas: os números nunca divergem.
 */
import { parseSeries, seriesKey } from './series.js';

export interface StatSession {
  id: string;
  comicId: string;
  title: string;
  startedAt: number;
  endedAt: number;
  /** Tempo com a tela visível e sinais de leitura. Ausente em sessões antigas. */
  activeMs?: number;
  pagesRead: number;
  finished?: boolean;
}

export interface ComicMeta {
  publisher?: string;
  series?: string;
  number?: string;
  year?: string;
  writers?: string[];
  artists?: string[];
  editors?: string[];
  characters?: string[];
  summary?: string;
  /** Ficha do arquivo (ComicInfo.xml) ou identificação confirmada pelo usuário. */
  source: 'arquivo' | 'confirmada';
}

export interface StatComic {
  id: string;
  title: string;
  importedAt: number;
  finishedAt?: number;
  meta?: ComicMeta;
}

/* ---------- Calendário no fuso do leitor ---------- */

export class Calendar {
  private f: Intl.DateTimeFormat;
  private cache = new Map<number, { day: string; hour: number }>();
  constructor(readonly tz: string) {
    this.f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    });
  }
  at(t: number) {
    const slot = Math.floor(t / 900_000);
    let v = this.cache.get(slot);
    if (!v) {
      const p = Object.fromEntries(this.f.formatToParts(slot * 900_000).map((x) => [x.type, x.value]));
      v = { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
      this.cache.set(slot, v);
    }
    return v;
  }
  day = (t: number) => this.at(t).day;
}

export function safeCalendar(tz: string | null | undefined) {
  try {
    return new Calendar(tz || 'America/Sao_Paulo');
  } catch {
    return new Calendar('America/Sao_Paulo');
  }
}

const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);
export const addDays = (day: string, n: number) => new Date(utc(day) + n * 864e5).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((utc(b) - utc(a)) / 864e5);
/** Segunda-feira da semana de um dia: é o identificador da retrospectiva. */
export const weekOf = (day: string) => addDays(day, -((new Date(utc(day)).getUTCDay() + 6) % 7));
export const isWeek = (s: string) => /^\d{4}-\d\d-\d\d$/.test(s) && !Number.isNaN(utc(s)) && weekOf(s) === s;
export const weekDays = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'];

export function formatWeek(week: string) {
  const a = new Date(utc(week));
  const b = new Date(utc(addDays(week, 6)));
  const d = (x: Date, o: Intl.DateTimeFormatOptions) => x.toLocaleDateString('pt-BR', { timeZone: 'UTC', ...o });
  const same = a.getUTCMonth() === b.getUTCMonth();
  return `${d(a, same ? { day: 'numeric' } : { day: 'numeric', month: 'long' })} a ${d(b, { day: 'numeric', month: 'long' })}`;
}

/* ---------- Tempo ---------- */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Sessões antigas não mediam atividade: a estimativa é limitada a 3 minutos por página. */
export const activeOf = (s: StatSession) =>
  s.activeMs ?? Math.min(Math.max(0, s.endedAt - s.startedAt), s.pagesRead * 3 * MINUTE);

/** Abrir e fechar uma HQ não conta como sessão de leitura. */
export const counts = (s: StatSession) => activeOf(s) >= 20_000 || s.pagesRead >= 3;

export function formatDuration(ms: number) {
  const m = Math.round(ms / MINUTE);
  if (m < 1) return ms > 0 ? 'menos de 1 min' : '0 min';
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
}

/* ---------- Resumo de um período ---------- */

export interface Summary {
  from: string;
  to: string;
  activeMs: number;
  pages: number;
  sessions: number;
  explored: number;
  finished: { comicId: string; title: string }[];
  top?: { comicId: string; title: string; pages: number; activeMs: number };
  /** Tempo ativo por dia do período, na ordem. */
  days: { day: string; activeMs: number; pages: number }[];
  bestDay?: { day: string; activeMs: number };
  hours: number[];
  bestHour?: number;
  longest?: { activeMs: number; title: string; startedAt: number };
  streak: number;
  character?: { name: string; pages: number };
  /** Há sessões anteriores à medição de tempo ativo. */
  estimated: boolean;
}

const argmax = (a: number[]) => a.reduce((best, v, i) => (v > a[best] ? i : best), 0);

function longestRun(days: Iterable<string>) {
  const list = [...new Set(days)].sort();
  let best = 0;
  let run = 0;
  list.forEach((d, i) => {
    run = i && daysBetween(list[i - 1], d) === 1 ? run + 1 : 1;
    best = Math.max(best, run);
  });
  return best;
}

export function summarize(all: StatSession[], comics: StatComic[], cal: Calendar, from: string, to: string): Summary {
  const inside = (t: number) => {
    const d = cal.day(t);
    return d >= from && d <= to;
  };
  const list = all.filter((s) => inside(s.startedAt) && counts(s));
  const byComic = new Map<string, { comicId: string; title: string; pages: number; activeMs: number }>();
  const byDay = new Map<string, { activeMs: number; pages: number }>();
  const hours = new Array<number>(24).fill(0);
  const names = new Map(comics.map((c) => [c.id, c]));
  const people = new Map<string, number>();
  let longest: Summary['longest'];

  for (const s of list) {
    const ms = activeOf(s);
    const title = names.get(s.comicId)?.title ?? s.title;
    const c = byComic.get(s.comicId) ?? { comicId: s.comicId, title, pages: 0, activeMs: 0 };
    c.pages += s.pagesRead;
    c.activeMs += ms;
    byComic.set(s.comicId, c);
    const { day, hour } = cal.at(s.startedAt);
    const d = byDay.get(day) ?? { activeMs: 0, pages: 0 };
    d.activeMs += ms;
    d.pages += s.pagesRead;
    byDay.set(day, d);
    hours[hour] += ms;
    if (!longest || ms > longest.activeMs) longest = { activeMs: ms, title, startedAt: s.startedAt };
    for (const p of names.get(s.comicId)?.meta?.characters ?? []) people.set(p, (people.get(p) ?? 0) + s.pagesRead);
  }

  const finished = new Map<string, { comicId: string; title: string }>();
  for (const s of all) if (s.finished && inside(s.endedAt)) finished.set(s.comicId, { comicId: s.comicId, title: names.get(s.comicId)?.title ?? s.title });
  for (const c of comics) if (c.finishedAt && inside(c.finishedAt)) finished.set(c.id, { comicId: c.id, title: c.title });

  const days: Summary['days'] = [];
  if (daysBetween(from, to) <= 62)
    for (let d = from; d <= to; d = addDays(d, 1)) days.push({ day: d, ...(byDay.get(d) ?? { activeMs: 0, pages: 0 }) });
  const best = [...byDay].sort((a, b) => b[1].activeMs - a[1].activeMs || b[1].pages - a[1].pages)[0];
  const top = [...byComic.values()].sort((a, b) => b.pages - a.pages || b.activeMs - a.activeMs)[0];
  const ranked = [...people].sort((a, b) => b[1] - a[1]);
  const activeMs = list.reduce((n, s) => n + activeOf(s), 0);

  return {
    from,
    to,
    activeMs,
    pages: list.reduce((n, s) => n + s.pagesRead, 0),
    sessions: list.length,
    explored: byComic.size,
    finished: [...finished.values()],
    top,
    days,
    bestDay: best && { day: best[0], activeMs: best[1].activeMs },
    hours,
    bestHour: activeMs > 0 ? argmax(hours) : undefined,
    longest,
    streak: longestRun(byDay.keys()),
    // Empate no primeiro lugar não aponta um favorito.
    character:
      ranked.length && (ranked.length === 1 || ranked[0][1] > ranked[1][1])
        ? { name: ranked[0][0], pages: ranked[0][1] }
        : undefined,
    estimated: list.some((s) => s.activeMs === undefined),
  };
}

export const summarizeWeek = (s: StatSession[], c: StatComic[], cal: Calendar, week: string) =>
  summarize(s, c, cal, week, addDays(week, 6));

/** Semanas com leitura, da mais recente para a mais antiga. */
export const weeksWithReading = (s: StatSession[], cal: Calendar) =>
  [...new Set(s.filter(counts).map((x) => weekOf(cal.day(x.startedAt))))].sort().reverse();

export function streaks(sessions: StatSession[], cal: Calendar, now: number) {
  const days = new Set(sessions.filter(counts).map((s) => cal.day(s.startedAt)));
  let d = cal.day(now);
  if (!days.has(d)) d = addDays(d, -1);
  let current = 0;
  for (; days.has(d); d = addDays(d, -1)) current++;
  return { current, best: longestRun(days) };
}

export interface Lifetime {
  pages: number;
  activeMs: number;
  finished: number;
  sessions: number;
  streak: number;
  bestStreak: number;
}

export function lifetime(sessions: StatSession[], comics: StatComic[], cal: Calendar, now: number): Lifetime {
  const list = sessions.filter(counts);
  const s = streaks(sessions, cal, now);
  return {
    pages: list.reduce((n, x) => n + x.pagesRead, 0),
    activeMs: list.reduce((n, x) => n + activeOf(x), 0),
    finished: finishedDates(sessions, comics).size,
    sessions: list.length,
    streak: s.current,
    bestStreak: s.best,
  };
}

/** Primeira conclusão de cada HQ. */
export function finishedDates(sessions: StatSession[], comics: StatComic[]) {
  const m = new Map<string, number>();
  const put = (id: string, t: number) => m.set(id, Math.min(m.get(id) ?? Infinity, t));
  for (const s of sessions) if (s.finished) put(s.comicId, s.endedAt);
  for (const c of comics) if (c.finishedAt) put(c.id, c.finishedAt);
  return m;
}

/* ---------- Identidade do leitor ---------- */

export interface ReaderTitle {
  id: string;
  name: string;
  reason: string;
}

const n = (x: number) => x.toLocaleString('pt-BR');

/**
 * Títulos que o período realmente comprova, do mais específico ao mais geral.
 * `scale` aumenta as exigências quando o período é a vida toda.
 */
export function readerTitles(all: StatSession[], comics: StatComic[], cal: Calendar, sum: Summary, scale = 1): ReaderTitle[] {
  const out: ReaderTitle[] = [];
  const add = (ok: boolean, id: string, name: string, reason: string) => ok && out.push({ id, name, reason });
  const list = all.filter((s) => counts(s) && cal.day(s.startedAt) >= sum.from && cal.day(s.startedAt) <= sum.to);
  const byId = new Map(comics.map((c) => [c.id, c]));
  const title = (s: StatSession) => byId.get(s.comicId)?.title ?? s.title;

  const issues = new Map<string, { name: string; ids: Set<string> }>();
  const publishers = new Map<string, number>();
  let known = 0;
  for (const s of list) {
    const k = seriesKey(title(s));
    const e = issues.get(k) ?? { name: parseSeries(title(s)).series, ids: new Set<string>() };
    e.ids.add(s.comicId);
    issues.set(k, e);
    const p = byId.get(s.comicId)?.meta?.publisher;
    if (p) {
      publishers.set(p, (publishers.get(p) ?? 0) + s.pagesRead);
      known += s.pagesRead;
    }
  }
  const saga = [...issues.values()].sort((a, b) => b.ids.size - a.ids.size)[0];
  const [house, housePages] = [...publishers].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  const night = sum.hours.reduce((a, v, h) => a + (h >= 22 || h < 5 ? v : 0), 0);
  const pace = sum.pages ? sum.activeMs / sum.pages : 0;
  const measured = list.filter((s) => s.activeMs !== undefined);

  add(!!saga && saga.ids.size >= 3 * scale, 'sagas', 'Mestre das Grandes Sagas', `${n(saga?.ids.size ?? 0)} edições de ${saga?.name}`);
  add((sum.longest?.activeMs ?? 0) >= HOUR * (scale > 1 ? 2 : 1), 'maratona', 'Maratonista de Quadrinhos', `Uma sessão de ${formatDuration(sum.longest?.activeMs ?? 0)}`);
  add(sum.streak >= 5 * scale || sum.activeMs >= 5 * HOUR * scale * scale, 'incansavel', 'Leitor Incansável', sum.streak >= 5 * scale ? `${sum.streak} dias seguidos lendo` : `${formatDuration(sum.activeMs)} de leitura`);
  add(issues.size >= 4 * scale, 'explorador', 'Explorador Multiversal', `${n(issues.size)} séries diferentes`);
  add(housePages >= 40 * scale && housePages / Math.max(1, sum.pages) >= 0.6 && known > 0, 'editora', `Especialista em ${house}`, `${Math.round((housePages / Math.max(1, sum.pages)) * 100)}% das páginas são da ${house}`);
  add(sum.finished.length >= 2 * scale, 'finalizador', 'Caçador de Finais', `${n(sum.finished.length)} quadrinhos concluídos`);
  add(sum.activeMs >= 30 * MINUTE && night / sum.activeMs >= 0.5, 'coruja', 'Vigilante da Madrugada', `${Math.round((night / Math.max(1, sum.activeMs)) * 100)}% da leitura depois das 22 h`);
  add(measured.length === list.length && sum.pages >= 20 * scale && pace >= 75_000, 'detalhes', 'Detetive dos Detalhes', `${Math.round(pace / 1000)} segundos por página, em média`);
  add(measured.length === list.length && sum.pages >= 40 * scale && pace > 0 && pace <= 15_000, 'relampago', 'Leitor Relâmpago', `${Math.round(pace / 1000)} segundos por página, em média`);
  add(scale > 1 && comics.length >= 25, 'colecionador', 'Colecionador de Histórias', `${n(comics.length)} quadrinhos na biblioteca`);
  if (!out.length && list.length) out.push({ id: 'ascensao', name: 'Herói em Ascensão', reason: `${n(sum.pages)} páginas em ${list.length === 1 ? '1 sessão' : `${n(list.length)} sessões`}` });
  return out;
}

/* ---------- Comparação ---------- */

export interface Change {
  key: 'activeMs' | 'pages' | 'sessions' | 'finished';
  label: string;
  before: number;
  after: number;
  /** Variação em %, ausente quando o período anterior foi zero. */
  percent?: number;
}

export function compare(before: Summary, after: Summary): Change[] {
  const c = (key: Change['key'], label: string, a: number, b: number): Change => ({
    key,
    label,
    before: a,
    after: b,
    percent: a > 0 ? Math.round(((b - a) / a) * 100) : undefined,
  });
  return [
    c('activeMs', 'Tempo de leitura', before.activeMs, after.activeMs),
    c('pages', 'Páginas', before.pages, after.pages),
    c('sessions', 'Sessões', before.sessions, after.sessions),
    c('finished', 'Concluídos', before.finished.length, after.finished.length),
  ];
}
