import { seriesKey } from './series.js';
import { activeOf, addDays, counts, finishedDates, type Calendar, type StatComic, type StatSession } from './stats.js';

export interface AchievementDef {
  id: string;
  name: string;
  description: string;
  criterion: string;
  icon: string;
  tier: 'bronze' | 'prata' | 'ouro';
  target: number;
  unit?: 'h';
}

export const ACHIEVEMENTS: AchievementDef[] = [
  { id: 'importar-1', name: 'Origem Secreta', description: 'Toda coleção começa com uma edição.', criterion: 'Importar o primeiro quadrinho', icon: 'PackageOpen', tier: 'bronze', target: 1 },
  { id: 'concluir-1', name: 'Fim do Primeiro Ato', description: 'Você foi da capa à última página.', criterion: 'Concluir o primeiro quadrinho', icon: 'BookCheck', tier: 'bronze', target: 1 },
  { id: 'paginas-100', name: 'Virador de Páginas', description: 'O polegar já está treinado.', criterion: 'Ler 100 páginas', icon: 'Files', tier: 'bronze', target: 100 },
  { id: 'horas-10', name: 'Tempo de Tela Bem Gasto', description: 'Dez horas dentro dos quadros.', criterion: 'Ler por 10 horas', icon: 'Hourglass', tier: 'bronze', target: 10, unit: 'h' },
  { id: 'maratona', name: 'Sem Pausa Para Respirar', description: 'Uma hora inteira em uma única sessão.', criterion: 'Uma sessão com 1 hora de leitura ativa', icon: 'Flame', tier: 'prata', target: 1 },
  { id: 'semana', name: 'Sete Dias de Universo', description: 'Uma semana inteira sem falhar.', criterion: 'Ler em 7 dias seguidos', icon: 'CalendarCheck', tier: 'prata', target: 7 },
  { id: 'madrugada', name: 'Turno da Noite', description: 'A cidade dorme. Você, não.', criterion: 'Ler por 10 minutos entre meia-noite e 5 h', icon: 'MoonStar', tier: 'prata', target: 1 },
  { id: 'series-5', name: 'Salto Entre Mundos', description: 'Cinco séries, cinco realidades.', criterion: 'Ler 5 séries diferentes', icon: 'Orbit', tier: 'prata', target: 5 },
  { id: 'concluir-10', name: 'Arco Completo', description: 'Dez histórias do começo ao fim.', criterion: 'Concluir 10 quadrinhos', icon: 'Trophy', tier: 'prata', target: 10 },
  { id: 'paginas-1000', name: 'Mil Quadros Depois', description: 'Mil páginas viradas, uma a uma.', criterion: 'Ler 1.000 páginas', icon: 'Layers', tier: 'prata', target: 1000 },
  { id: 'importar-25', name: 'Estante Blindada', description: 'Uma coleção que impõe respeito.', criterion: 'Ter importado 25 quadrinhos', icon: 'LibraryBig', tier: 'prata', target: 25 },
  { id: 'horas-100', name: 'Lenda Viva', description: 'Cem horas de histórias na memória.', criterion: 'Ler por 100 horas', icon: 'Crown', tier: 'ouro', target: 100, unit: 'h' },
  { id: 'paginas-5000', name: 'Arquivo Vivo', description: 'Cinco mil páginas depois, nada escapa.', criterion: 'Ler 5.000 páginas', icon: 'Database', tier: 'ouro', target: 5000 },
  { id: 'concluir-50', name: 'Saga Infinita', description: 'Cinquenta finais. E contando.', criterion: 'Concluir 50 quadrinhos', icon: 'Infinity', tier: 'ouro', target: 50 },
];

export interface AchievementState {
  id: string;
  value: number;
  target: number;
  /** Momento em que o critério foi atingido, tirado dos próprios registros. */
  unlockedAt?: number;
}

export function evaluateAchievements(sessions: StatSession[], comics: StatComic[], cal: Calendar): AchievementState[] {
  const list = sessions.filter(counts).sort((a, b) => a.startedAt - b.startedAt);
  const total = new Map<string, number>();
  const when = new Map<string, number>();
  const reach = (id: string, value: number, at: number) => {
    const def = ACHIEVEMENTS.find((a) => a.id === id)!;
    total.set(id, Math.max(total.get(id) ?? 0, value));
    if (value >= def.target && !when.has(id)) when.set(id, at);
  };

  let pages = 0;
  let ms = 0;
  let run = 0;
  let lastDay = '';
  const series = new Set<string>();
  const titles = new Map(comics.map((c) => [c.id, c.title]));
  for (const s of list) {
    pages += s.pagesRead;
    ms += activeOf(s);
    series.add(seriesKey(titles.get(s.comicId) ?? s.title));
    const { day, hour } = cal.at(s.startedAt);
    if (day !== lastDay) {
      run = lastDay && addDays(lastDay, 1) === day ? run + 1 : 1;
      lastDay = day;
    }
    for (const id of ['paginas-100', 'paginas-1000', 'paginas-5000']) reach(id, pages, s.endedAt);
    for (const id of ['horas-10', 'horas-100']) reach(id, ms / 3_600_000, s.endedAt);
    reach('maratona', Math.min(1, activeOf(s) / 3_600_000), s.endedAt);
    reach('semana', run, s.endedAt);
    reach('series-5', series.size, s.endedAt);
    if (hour < 5) reach('madrugada', Math.min(1, activeOf(s) / 600_000), s.endedAt);
  }
  [...comics]
    .sort((a, b) => a.importedAt - b.importedAt)
    .forEach((c, i) => ['importar-1', 'importar-25'].forEach((id) => reach(id, i + 1, c.importedAt)));
  [...finishedDates(sessions, comics).values()]
    .sort((a, b) => a - b)
    .forEach((t, i) => ['concluir-1', 'concluir-10', 'concluir-50'].forEach((id) => reach(id, i + 1, t)));

  return ACHIEVEMENTS.map((a) => ({
    id: a.id,
    target: a.target,
    value: Math.min(a.target, total.get(a.id) ?? 0),
    unlockedAt: when.get(a.id),
  }));
}
