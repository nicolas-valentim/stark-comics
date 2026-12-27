import { useMemo } from 'react';
import { evaluateAchievements } from '../../shared/achievements.js';
import {
  Calendar,
  lifetime,
  readerTitles,
  streaks,
  summarize,
  summarizeWeek,
  weekOf,
  weeksWithReading,
  type StatComic,
  type StatSession,
} from '../../shared/stats.js';
import type { Comic, Session } from './db';
import { library } from './library';

export const calendar = new Calendar(Intl.DateTimeFormat().resolvedOptions().timeZone);
export const today = () => calendar.day(Date.now());
export const thisWeek = () => weekOf(today());

export const statData = (): { sessions: StatSession[]; comics: StatComic[] } => library.get();

export function useReading() {
  const sessions = library.use((s) => s.sessions) as Session[];
  const comics = library.use((s) => s.comics) as Comic[];
  return useMemo(() => {
    const all = summarize(sessions, comics, calendar, '2000-01-01', today());
    return {
      sessions,
      comics,
      total: lifetime(sessions, comics, calendar, Date.now()),
      all,
      titles: readerTitles(sessions, comics, calendar, all, 2),
      achievements: evaluateAchievements(sessions, comics, calendar),
      weeks: weeksWithReading(sessions, calendar),
      streak: streaks(sessions, calendar, Date.now()),
    };
  }, [sessions, comics]);
}

export const week = (w: string) => {
  const { sessions, comics } = statData();
  return summarizeWeek(sessions, comics, calendar, w);
};
