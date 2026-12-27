import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Play, Share2 } from 'lucide-react';
import { addDays, compare, formatDuration, formatWeek, summarize, type Summary } from '../../shared/stats.js';
import { Button, Empty, Segmented } from '../components/ui';
import { plural } from '../lib/library';
import { calendar, thisWeek, today, useReading, week as weekSummary } from '../lib/reading-stats';
import { go } from '../lib/router';
import { playRecap, recapView } from './data';

const MONTH = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('pt-BR', { month: 'short', timeZone: 'UTC' }).replace('.', '');
const monthRange = (m: string): [string, string] => [`${m}-01`, addDays(`${m === `${m.slice(0, 4)}-12` ? `${Number(m.slice(0, 4)) + 1}-01` : `${m.slice(0, 5)}${String(Number(m.slice(5)) + 1).padStart(2, '0')}`}-01`, -1)];

export function RecapHub() {
  const { sessions, comics, weeks } = useReading();
  const current = thisWeek();
  const past = weeks.filter((w) => w < current);
  const hasNow = weeks.includes(current);
  const newest = past[0];
  const years = [...new Set([...weeks.map((w) => w.slice(0, 4)), ...sessions.map((s) => calendar.day(s.startedAt).slice(0, 4))])].sort().reverse();
  const [year, setYear] = useState(years[0] ?? today().slice(0, 4));

  if (!weeks.length)
    return (
      <div className="px-5 pt-6 pb-32">
        <Empty title="Sua primeira retrospectiva está sendo escrita" action={<Button variant="primary" onClick={() => go('biblioteca')}>Escolher uma HQ</Button>}>
          Leia pelo menos uma sessão e o Stark Recap da semana aparece aqui, só com números reais.
        </Empty>
      </div>
    );
  const lead = hasNow && !newest ? current : (newest ?? current);
  return (
    <div className="pb-32 md:pb-24">
      <section className="relative overflow-hidden bg-[linear-gradient(120deg,#2b0a6b,#b4007a_55%,#f0142f)] text-white">
        <div className="halftone absolute inset-0 opacity-30 [--dot:#fff] [mask-image:linear-gradient(110deg,transparent_35%,black)]" aria-hidden="true" />
        <div className="relative mx-auto max-w-6xl px-5 py-12 md:px-9 md:py-16">
          <p className="caption text-lg">{lead === current ? 'A semana em andamento...' : 'Sua última semana completa...'}</p>
          <h1 className="mt-5 text-6xl md:text-8xl">Stark Recap</h1>
          <p className="mt-3 text-xl">{formatWeek(lead)}</p>
          <div className="mt-8 flex flex-wrap gap-4 pl-2">
            <Button variant="primary" className="min-h-15 text-xl [--plate:#00c8ff] !text-[#03131c]" onClick={() => playRecap(lead)}>
              <Play size={22} className="fill-current" /> Assistir
            </Button>
            <Button className="min-h-15 !bg-black/35 !text-white !ring-white/30" onClick={() => recapView.set({ sharing: lead })}>
              <Share2 size={20} /> Compartilhar
            </Button>
            {hasNow && lead !== current && (
              <Button className="min-h-15 !bg-black/35 !text-white !ring-white/30" onClick={() => playRecap(current)}>
                Parcial desta semana
              </Button>
            )}
          </div>
        </div>
      </section>

      <div className="mx-auto max-w-6xl space-y-14 px-5 pt-11 md:px-9">
        <Months sessions={sessions} comics={comics} year={year} years={years} onYear={setYear} />
        {weeks.length > 1 && <Compare weeks={weeks} />}
        <section>
          <div className="mb-4 flex flex-wrap items-center gap-4">
            <h2 className="flex-1 text-3xl md:text-4xl">Semanas de {year}</h2>
            <Button onClick={() => go('historico')}>Histórico de sessões</Button>
          </div>
          <ul className="grid gap-3 md:grid-cols-2">
            {weeks.filter((w) => w.startsWith(year)).map((w) => (
              <WeekRow key={w} week={w} now={w === current} />
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

function WeekRow({ week, now }: { week: string; now: boolean }) {
  const s = weekSummary(week);
  const max = Math.max(...s.days.map((d) => d.activeMs), 1);
  return (
    <li>
      <button type="button" onClick={() => playRecap(week)} className="flex w-full items-center gap-5 rounded-xl bg-panel p-5 text-left ring-1 ring-line hover:ring-blue active:ring-blue">
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{formatWeek(week)}{now && ', em andamento'}</span>
          <span className="block text-sm text-dim">{formatDuration(s.activeMs)}, {plural(s.pages, 'página', 'páginas')}</span>
        </span>
        <span className="flex h-10 w-24 items-end gap-1" aria-hidden="true">
          {s.days.map((d) => <span key={d.day} className={`flex-1 ${d.activeMs ? 'bg-blue' : 'bg-line'}`} style={{ height: `${Math.max(6, (d.activeMs / max) * 100)}%` }} />)}
        </span>
        <Play size={20} className="shrink-0 text-blue" />
      </button>
    </li>
  );
}

type Data = Pick<ReturnType<typeof useReading>, 'sessions' | 'comics'>;

function Months({ sessions, comics, year, years, onYear }: Data & { year: string; years: string[]; onYear(y: string): void }) {
  const [unit, setUnit] = useState<'pages' | 'activeMs'>('pages');
  const months = useMemo(
    () => Array.from({ length: 12 }, (_, i) => {
      const m = `${year}-${String(i + 1).padStart(2, '0')}`;
      const [a, b] = monthRange(m);
      return { m, s: summarize(sessions, comics, calendar, a, b) };
    }),
    [sessions, comics, year],
  );
  const total = useMemo(() => summarize(sessions, comics, calendar, `${year}-01-01`, `${year}-12-31`), [sessions, comics, year]);
  const max = Math.max(...months.map((x) => x.s[unit]), 1);
  const show = (v: number) => (unit === 'pages' ? v.toLocaleString('pt-BR') : formatDuration(v));
  return (
    <section>
      <div className="mb-5 flex flex-wrap items-center gap-4">
        <h2 className="flex-1 text-3xl md:text-4xl">Seu ano em leitura</h2>
        <select value={year} onChange={(e) => onYear(e.target.value)} aria-label="Ano" className="h-12 rounded-lg bg-panel px-4 ring-1 ring-line">
          {years.map((y) => <option key={y}>{y}</option>)}
        </select>
        <div className="w-60"><Segmented<'pages' | 'activeMs'> label="Medida" value={unit} onChange={setUnit} options={[{ value: 'pages', label: 'Páginas' }, { value: 'activeMs', label: 'Tempo' }]} /></div>
      </div>
      <p className="mb-5 text-lg">
        {year}: <strong>{plural(total.pages, 'página', 'páginas')}</strong>, <strong>{formatDuration(total.activeMs)}</strong>, {plural(total.finished.length, 'HQ concluída', 'HQs concluídas')}
        {total.top && <>. Mais lida: <strong>{total.top.title}</strong></>}.
      </p>
      <div className="flex h-56 gap-1.5 rounded-xl bg-panel p-5 ring-1 ring-line md:gap-3">
        {months.map(({ m, s }) => (
          <div key={m} className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1.5 text-xs md:text-sm" title={`${MONTH(m)}: ${show(s[unit])}`}>
            {s[unit] > 0 && <span className="tabular-nums max-md:hidden">{show(s[unit])}</span>}
            <span className={`w-full ${s[unit] ? 'bg-blue' : 'bg-line'}`} style={{ height: s[unit] ? `${Math.max(3, (s[unit] / max) * 76)}%` : 3 }} />
            <span className="text-dim">{MONTH(m)}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function Compare({ weeks }: { weeks: string[] }) {
  const [a, setA] = useState(weeks[1]);
  const [b, setB] = useState(weeks[0]);
  const [x, y]: Summary[] = [weekSummary(a), weekSummary(b)];
  const pick = (label: string, v: string, set: (w: string) => void) => (
    <label className="min-w-0 flex-1 basis-56">
      <span className="mb-1.5 block text-dim">{label}</span>
      <select value={v} onChange={(e) => set(e.target.value)} className="h-12 w-full rounded-lg bg-bg px-3 ring-1 ring-line">
        {weeks.map((w) => <option key={w} value={w}>{formatWeek(w)}, {w.slice(0, 4)}</option>)}
      </select>
    </label>
  );
  return (
    <section>
      <h2 className="mb-4 text-3xl md:text-4xl">Comparar semanas</h2>
      <div className="rounded-xl bg-panel p-5 ring-1 ring-line">
        <div className="flex flex-wrap gap-4">{pick('De', a, setA)}{pick('Para', b, setB)}</div>
        <ul className="mt-4 divide-y divide-line">
          {compare(x, y).map((c) => {
            const f = (v: number) => (c.key === 'activeMs' ? formatDuration(v) : v.toLocaleString('pt-BR'));
            const up = c.after > c.before;
            return (
              <li key={c.key} className="grid grid-cols-[1fr_auto_auto] items-center gap-x-5 py-3">
                <span>{c.label}</span>
                <span className="tabular-nums">{f(c.before)} <span className="text-dim">para</span> <strong>{f(c.after)}</strong></span>
                <span className={`flex w-20 items-center justify-end gap-1 tabular-nums ${c.after === c.before ? 'text-dim' : up ? 'text-blue' : 'text-gold'}`}>
                  {c.after !== c.before && (up ? <ArrowUp size={16} /> : <ArrowDown size={16} />)}
                  {c.percent === undefined ? (c.after ? 'novo' : 'igual') : `${Math.abs(c.percent)}%`}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
