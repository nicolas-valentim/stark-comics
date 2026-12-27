import { compare, formatDuration, formatWeek, readerTitles, summarizeWeek, addDays, weekDays, type Change, type ReaderTitle, type Summary } from '../../shared/stats.js';
import type { RecapField } from '../../shared/social.js';
import { calendar, statData, thisWeek } from '../lib/reading-stats';
import { createStore } from '../lib/store';

export interface Recap {
  week: string;
  label: string;
  /** A semana ainda não terminou. */
  partial: boolean;
  now: Summary;
  before: Summary;
  style?: ReaderTitle;
  changes: Change[];
}

export function buildRecap(week: string): Recap {
  const { sessions, comics } = statData();
  const now = summarizeWeek(sessions, comics, calendar, week);
  const before = summarizeWeek(sessions, comics, calendar, addDays(week, -7));
  return { week, label: formatWeek(week), partial: week === thisWeek(), now, before, style: readerTitles(sessions, comics, calendar, now)[0], changes: compare(before, now) };
}

export const dayName = (day: string) => weekDays[(new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7];

/** Valores de cada estatística que pode ser compartilhada. Sem dado, sem campo. */
export function shareValues(r: Recap): Partial<Record<RecapField['id'], string>> {
  const s = r.now;
  return {
    tempo: formatDuration(s.activeMs),
    paginas: s.pages.toLocaleString('pt-BR'),
    sessoes: String(s.sessions),
    explorados: String(s.explored),
    concluidos: String(s.finished.length),
    dia: s.bestDay && dayName(s.bestDay.day),
    sequencia: `${s.streak} ${s.streak === 1 ? 'dia' : 'dias'}`,
    estilo: r.style?.name,
    titulo: s.top?.title,
  };
}

export const recapView = createStore<{ playing?: string; sharing?: string }>({});
export const playRecap = (week: string) => recapView.set({ playing: week });

const SEEN = 'stark-recap-visto';
export const seenRecap = () => {
  try {
    return localStorage.getItem(SEEN) ?? '';
  } catch {
    return '';
  }
};
export const markSeen = (week: string) => {
  try {
    if (week > seenRecap()) localStorage.setItem(SEEN, week);
  } catch {
    /* o aviso volta a aparecer */
  }
};
