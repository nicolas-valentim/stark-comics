import type { Comic } from '../lib/db';
import {
  askDelete,
  askRename,
  askRestart,
  findComic,
  fold,
  formatBytes,
  lastRead,
  library,
  nextIssue,
  parseSeries,
  plural,
  progressOf,
  setFavorite,
  sortComics,
  statusOf,
  type SortKey,
} from '../lib/library';
import { back, go } from '../lib/router';
import { currentPage, reading } from '../lib/reading';
import { setFullscreen } from '../lib/pwa';
import { settings, type Settings } from '../lib/settings';
import { storageInfo, isLow } from '../lib/storage';
import { ui } from '../lib/ui-store';
import { ACHIEVEMENTS, evaluateAchievements } from '../../shared/achievements.js';
import type { Activity, FriendsList, Notification } from '../../shared/social.js';
import { addDays, compare, formatDuration, formatWeek, summarize } from '../../shared/stats.js';
import { account, api as cloud } from '../cloud/account';
import { syncNow, sync } from '../cloud/sync';
import { insights } from '../insights/Insights';
import { calendar, thisWeek, today, week as weekSummary } from '../lib/reading-stats';
import { playRecap } from '../recap/data';
import { social } from '../social/Friends';
import { libraryView } from '../views/library-view';

export interface Reply {
  text: string;
  actions?: { label: string; command: string }[];
  links?: { title: string; url: string }[];
}

const pct = (c: Comic) => `${Math.round(progressOf(c) * 100)}% lida`;
const at = (c: Comic) => `página ${c.lastPage + 1} de ${c.pageCount}`;
const openAction = (c: Comic) => ({ label: `Abrir ${c.title}`, command: `abrir ${c.title}` });

export function list(items: Comic[], line: (c: Comic) => string, max = 8) {
  const rows = items.slice(0, max).map((c) => `- **${c.title}**: ${line(c)}`);
  if (items.length > max) rows.push(`- e mais ${items.length - max}`);
  return rows.join('\n');
}

/* ---------- Busca por nome ---------- */

const STOP = new Set('a o as os um uma de do da dos das e em no na hq hqs quadrinho quadrinhos revista gibi edicao numero n minha meu chamada chamado'.split(' '));
const tokens = (s: string) =>
  fold(s)
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !STOP.has(t))
    .map((t) => (/^\d+$/.test(t) ? String(Number(t)) : t));

export function searchComics(query: string): Comic[] {
  const q = tokens(query);
  if (!q.length) return [];
  return library
    .get()
    .comics.map((c) => {
      const t = tokens(c.title);
      const hits = q.filter((x) => t.some((y) => (/^\d+$/.test(x) ? x === y : y.startsWith(x) || (x.length > 4 && x.startsWith(y) && y.length > 3))));
      return { c, score: hits.length / q.length, extra: t.length - hits.length };
    })
    .filter((r) => r.score >= 0.6)
    .sort((a, b) => b.score - a.score || a.extra - b.extra || (b.c.lastReadAt ?? 0) - (a.c.lastReadAt ?? 0))
    .map((r) => r.c);
}

/** HQ citada no texto; sem citação, a que está aberta ou a última lida. */
function subject(rest: string): Comic | undefined {
  const named = rest.trim() && searchComics(rest)[0];
  return named || findComic(reading.get().comicId) || lastRead();
}

const NEW_READER = 'Sua biblioteca ainda está vazia. Importe um CBR, CBZ ou ZIP e eu cuido do resto.';
export const importAction = [{ label: 'Importar quadrinhos', command: 'importar' }];

function set(patch: Partial<Settings>, text: string): Reply {
  settings.set(patch);
  return { text };
}

/* ---------- Ajuda sobre o próprio aplicativo ---------- */

const TOPICS: [RegExp, () => Reply][] = [
  [
    /recap|retrospectiva/,
    () => ({
      text: 'Toda segunda-feira, o **Stark Recap** da semana que terminou aparece no início. Ele usa só suas sessões reais e conta apenas o tempo em que você estava lendo de fato. Dá para rever semanas antigas, comparar períodos e gerar imagens.',
      actions: [{ label: 'Abrir retrospectiva', command: 'abrir retrospectiva' }],
    }),
  ],
  [
    /insight/,
    () => ({ text: 'No leitor, toque em **Stark Insights**. Há curiosidades da edição, personagens, bastidores, referências e universo, além da análise da página atual. Cada cartão diz de onde veio, e nada adiante da sua página é revelado.' }),
  ],
  [
    /\bconta\b|nuvem|amig/,
    () => ({
      text: 'Com uma conta, sua biblioteca, seu progresso e seus ajustes aparecem em todos os aparelhos, e você pode ter amigos. Tudo começa privado: você escolhe o que mostrar em **Ajustes > Conta e nuvem**.',
      actions: [{ label: 'Abrir ajustes', command: 'abrir configurações' }],
    }),
  ],
  [
    /import|adicion|coloc|cbr|cbz|\bzip\b/,
    () => ({
      text: 'Toque em **Importar** e escolha um ou mais arquivos CBR, CBZ ou ZIP com imagens. Se o app estiver instalado, também dá para usar **Compartilhar** no gerenciador de arquivos do Android.\n\nTudo é extraído aqui no aparelho. Se um arquivo falhar, eu digo o motivo: senha, dano ou formato incompatível.',
      actions: importAction,
    }),
  ],
  [
    /backup|copia de seguranca|restaur/,
    () => ({
      text: 'Em **Ajustes > Backup** há duas opções:\n- **Completo**: inclui os quadrinhos, o progresso e os ajustes.\n- **Só dados**: um arquivo pequeno com progresso, favoritos e histórico.\n\nRestaurar soma ao que já existe; nada é apagado.',
      actions: [{ label: 'Abrir ajustes', command: 'abrir configurações' }],
    }),
  ],
  [
    /instal|offline|sem internet/,
    () => ({
      text: 'No Chrome do Android, abra o menu e toque em **Instalar app**. Também há um botão em **Ajustes > Aplicativo** quando o navegador permite. Depois da primeira abertura, a leitura funciona sem internet. Só as minhas respostas de IA precisam de conexão.',
    }),
  ],
  [
    /spoiler/,
    () => ({
      text: 'Eu só recebo a página em que você está e as anteriores. Nada adiante dela é enviado à IA, e a instrução que recebo proíbe revelar o que vem depois.',
    }),
  ],
  [
    /page ?flip|virada|animac|efeito|transic/,
    () => ({
      text: 'São três efeitos de virada:\n- **Page Flip 3D**: a folha se curva e acompanha o dedo.\n- **Slide**: a página desliza para o lado.\n- **Instantâneo**: troca direta, sem animação.\n\nA velocidade fica em **Ajustes > Leitura**, ou peça "animação mais rápida".',
      actions: [
        { label: 'Usar Page Flip 3D', command: 'efeito page flip' },
        { label: 'Usar Slide', command: 'efeito slide' },
      ],
    }),
  ],
  [
    /zoom|ampliar/,
    () => ({
      text: 'Faça a pinça com dois dedos ou toque duas vezes no centro da página. Com a página ampliada, arraste para mover; outro toque duplo volta ao normal.',
    }),
  ],
  [
    /gesto|toque|naveg|controle|vir(ar|o) a pagina/,
    () => ({
      text: '- **Bordas da tela**: página anterior ou próxima.\n- **Arrastar para o lado**: puxa a folha.\n- **Toque no centro**: mostra ou esconde os controles.\n- **Toque duplo no centro ou pinça**: zoom.\n- **Teclado**: setas, espaço, F para tela cheia, D para uma ou duas páginas.',
    }),
  ],
  [
    /modo|leitura|configurac|ajuste/,
    () => ({
      text: 'Há quatro modos de leitura:\n- **Automático**: uma página em pé, duas deitado.\n- **Uma página**\n- **Duas páginas**\n- **Rolagem contínua**\n\nO enquadramento pode ser pela tela, pela largura ou pela altura.',
      actions: [{ label: 'Abrir ajustes', command: 'abrir configurações' }],
    }),
  ],
  [
    /\bia\b|inteligencia|api|modo limitado/,
    () => ({
      text: 'Para conversas livres, o servidor do app precisa de uma chave de IA no arquivo `.env`. A chave fica só no servidor. Sem ela, continuo abrindo HQs, consultando seu progresso e mudando o leitor.',
      actions: [{ label: 'Abrir ajustes', command: 'abrir configurações' }],
    }),
  ],
];

/* ---------- Organização ---------- */

function organize(): Reply {
  const all = library.get().comics;
  if (!all.length) return { text: NEW_READER, actions: importAction };
  const series = new Map<string, { name: string; issues: number[]; n: number }>();
  for (const c of all) {
    const p = parseSeries(c.title);
    const s = series.get(fold(p.series)) ?? { name: p.series, issues: [], n: 0 };
    s.n++;
    if (p.issue !== null) s.issues.push(p.issue);
    series.set(fold(p.series), s);
  }
  const groups = [...series.values()].filter((s) => s.n > 1).sort((a, b) => b.n - a.n);
  const gaps = groups.flatMap((s) => {
    const have = new Set(s.issues);
    const lo = Math.min(...have);
    const hi = Math.max(...have);
    if (hi - lo > 60) return [];
    const miss = [];
    for (let i = lo; i <= hi; i++) if (!have.has(i)) miss.push(i);
    return miss.length ? [`${s.name}: ${miss.slice(0, 6).join(', ')}${miss.length > 6 ? '...' : ''}`] : [];
  });
  const twice = groups.flatMap((s) => {
    const dup = s.issues.filter((x, i) => s.issues.indexOf(x) !== i);
    return dup.length ? [`${s.name} ${[...new Set(dup)].join(', ')}`] : [];
  });
  const done = all.filter((c) => c.finishedAt);
  const lines = [`Você tem ${plural(all.length, 'quadrinho', 'quadrinhos')}, ${formatBytes(all.reduce((n, c) => n + c.sizeBytes, 0))} no total.`];
  if (groups.length) lines.push(`- **Séries**: ${groups.slice(0, 5).map((g) => `${g.name} (${g.n})`).join(', ')}`);
  if (gaps.length) lines.push(`- **Edições que faltam**: ${gaps.join('; ')}`);
  if (twice.length) lines.push(`- **Possíveis repetidas**: ${twice.join('; ')}`);
  if (done.length) lines.push(`- **Já concluídas**: ${done.length}, ocupando ${formatBytes(done.reduce((n, c) => n + c.sizeBytes, 0))}`);
  return {
    text: lines.join('\n'),
    actions: [
      { label: 'Ordenar por nome', command: 'ordenar por nome' },
      ...(done.length ? [{ label: 'Ver concluídas', command: 'mostrar concluídas' }] : []),
    ],
  };
}

function showLibrary(patch: Partial<ReturnType<typeof libraryView.get>>) {
  libraryView.set({ query: '', filter: 'todas', ...patch });
  go('biblioteca');
}

/* ---------- Conta, estatísticas e amigos ---------- */

function noAccount(): Reply | null {
  const { me, config } = account.get();
  if (me) return null;
  return config ? { text: 'Você ainda não entrou em uma conta. Amigos e nuvem fazem parte dela.', actions: [{ label: 'Entrar ou criar conta', command: 'entrar na conta' }] } : { text: 'Este endereço não tem o servidor de contas, então não há amigos nem nuvem aqui.' };
}

/** Período citado na pergunta. */
function period(t: string): { from: string; to: string; label: string } {
  const now = today();
  const w = thisWeek();
  if (/semana passada|ultima semana/.test(t)) return { from: addDays(w, -7), to: addDays(w, -1), label: 'na semana passada' };
  if (/\bhoje\b/.test(t)) return { from: now, to: now, label: 'hoje' };
  if (/\bontem\b/.test(t)) return { from: addDays(now, -1), to: addDays(now, -1), label: 'ontem' };
  if (/\bmes\b/.test(t)) return { from: `${now.slice(0, 7)}-01`, to: now, label: 'neste mês' };
  if (/\bano\b/.test(t)) return { from: `${now.slice(0, 4)}-01-01`, to: now, label: 'neste ano' };
  if (/no total|ao todo|ate hoje|desde o inicio|na vida/.test(t)) return { from: '2000-01-01', to: now, label: 'desde o início' };
  return { from: w, to: now, label: 'nesta semana' };
}

async function accountCommand(t: string): Promise<Reply | null> {
  const { sessions, comics } = library.get();
  const sum = (p: { from: string; to: string }) => summarize(sessions, comics, calendar, p.from, p.to);

  if (/compara|evolu(cao|i)|em relacao a|melhor que (a )?semana/.test(t) && /semana|evolu|leitura/.test(t)) {
    const w = thisWeek();
    const [a, b] = [weekSummary(addDays(w, -7)), weekSummary(w)];
    if (!a.sessions && !b.sessions) return { text: 'Ainda não há leitura nestas duas semanas para comparar.' };
    const f = (k: string, v: number) => (k === 'activeMs' ? formatDuration(v) : v.toLocaleString('pt-BR'));
    return {
      text: `Semana passada e esta, até agora:\n${compare(a, b).map((c) => `- **${c.label}**: ${f(c.key, c.before)} para ${f(c.key, c.after)}${c.percent === undefined ? '' : ` (${c.percent > 0 ? '+' : ''}${c.percent}%)`}`).join('\n')}\n\nA semana ainda não terminou.`,
      actions: [{ label: 'Abrir o Stark Recap', command: 'abrir retrospectiva' }],
    };
  }
  if (/quant(o tempo|as horas|os minutos).*(li|leitura|lendo|passei)|(tempo|horas) de leitura/.test(t)) {
    const p = period(t);
    const s = sum(p);
    if (!s.sessions) return { text: `Nenhuma leitura registrada ${p.label}.` };
    return { text: `Você leu por **${formatDuration(s.activeMs)}** ${p.label}, em ${plural(s.sessions, 'sessão', 'sessões')} e ${plural(s.pages, 'página', 'páginas')}.${s.estimated ? ' Parte é estimativa: há sessões anteriores à medição de tempo ativo.' : ''}` };
  }
  if (/quantas paginas.*(li|virei|leitura)/.test(t)) {
    const p = period(t);
    return { text: `**${plural(sum(p).pages, 'página', 'páginas')}** ${p.label}.` };
  }
  if (/(quadrinho|hq|revista|gibi).*mais lid|mais li\b/.test(t)) {
    const p = period(t);
    const s = sum(p);
    if (!s.top) return { text: `Nenhuma leitura registrada ${p.label}.` };
    return { text: `**${s.top.title}**, com ${plural(s.top.pages, 'página', 'páginas')} em ${formatDuration(s.top.activeMs)} ${p.label}.` };
  }
  if (/conquista/.test(t)) {
    const list = evaluateAchievements(sessions, comics, calendar);
    const on = list.filter((a) => a.unlockedAt).sort((a, b) => b.unlockedAt! - a.unlockedAt!);
    const near = list.filter((a) => !a.unlockedAt && a.value > 0).sort((a, b) => b.value / b.target - a.value / a.target)[0];
    const def = (id: string) => ACHIEVEMENTS.find((a) => a.id === id)!;
    return {
      text: `${on.length ? `${on.length} de ${list.length} conquistas:\n${on.slice(0, 8).map((a) => `- **${def(a.id).name}**: ${def(a.id).criterion.toLowerCase()}`).join('\n')}` : 'Nenhuma conquista ainda.'}${near ? `\n\nA mais próxima é **${def(near.id).name}**, em ${Math.floor((near.value / near.target) * 100)}%.` : ''}`,
      actions: [{ label: 'Abrir meu perfil', command: 'abrir meu perfil' }],
    };
  }
  if (/(sequencia|dias seguidos)/.test(t)) {
    const s = sum({ from: '2000-01-01', to: today() });
    const { streaks } = await import('../../shared/stats.js');
    const k = streaks(sessions, calendar, Date.now());
    return { text: s.sessions ? `Sequência atual: **${plural(k.current, 'dia', 'dias')}**. Seu recorde é de ${plural(k.best, 'dia', 'dias')}.` : 'Sua sequência começa na próxima leitura.' };
  }
  if (/(retrospectiva|recap)/.test(t) && /(amig|quem)/.test(t)) {
    const no = noAccount();
    if (no) return no;
    const { activities } = await cloud<{ activities: Activity[] }>('GET', 'feed');
    const r = activities.filter((a) => a.kind === 'recap' && !a.mine && a.recap);
    return r.length ? { text: `Compartilharam:\n${r.slice(0, 8).map((a) => `- **${a.user.displayName}**: semana de ${formatWeek(a.recap!.week)}`).join('\n')}`, actions: [{ label: 'Abrir o feed', command: 'abrir feed' }] } : { text: 'Nenhum amigo compartilhou retrospectiva recentemente.' };
  }
  if (/^((abr|mostr|ver|toc|assist|vej)\w* .*)?(retrospectiva|recap)( da semana)?( passada)?$/.test(t)) {
    const w = thisWeek();
    const wanted = /passada/.test(t) || !weekSummary(w).sessions ? addDays(w, -7) : w;
    if (!weekSummary(wanted).sessions) return { text: 'Ainda não há leitura suficiente para uma retrospectiva.' };
    playRecap(wanted);
    return { text: 'Preparando sua retrospectiva.' };
  }
  if (/amig/.test(t) && /(quant|quem|list|mostr|meus)/.test(t)) {
    const no = noAccount();
    if (no) return no;
    const f = await cloud<FriendsList>('GET', 'amigos');
    const wait = f.incoming.length ? ` Há ${plural(f.incoming.length, 'solicitação esperando', 'solicitações esperando')} você.` : '';
    return { text: f.friends.length ? `Você tem **${plural(f.friends.length, 'amigo', 'amigos')}**: ${f.friends.slice(0, 10).map((x) => x.displayName).join(', ')}.${wait}` : `Nenhum amigo por enquanto.${wait}`, actions: [{ label: 'Abrir Social', command: 'abrir amigos' }] };
  }
  if (/notificac/.test(t)) {
    const no = noAccount();
    if (no) return no;
    const { notifications } = await cloud<{ notifications: Notification[] }>('GET', 'notificacoes');
    const n = notifications.filter((x) => !x.read).length;
    social.set({ bell: true });
    return { text: n ? `${plural(n, 'notificação nova', 'notificações novas')}.` : 'Nenhuma notificação nova.' };
  }
  if (/sincroniz/.test(t)) {
    const no = noAccount();
    if (no) return no;
    await syncNow();
    const s = sync.get();
    const left = comics.filter((c) => c.owner && c.local !== false && !c.cloudFile).length;
    return { text: s.state === 'erro' || s.state === 'offline' ? `Não consegui sincronizar. ${s.message ?? ''}` : `Progresso e metadados em dia.${left ? ` ${plural(left, 'arquivo ainda está', 'arquivos ainda estão')} na fila de envio.` : ' Todos os arquivos da conta estão na nuvem.'}` };
  }
  if (/insight|curiosidade/.test(t) && !/^(o que|como)/.test(t)) {
    if (!reading.get().comicId) return { text: 'Abra uma HQ e eu mostro as curiosidades dela.' };
    insights.set({ open: true, topic: /pagina/.test(t) ? 'pagina' : insights.get().topic });
    return { text: 'Stark Insights aberto.' };
  }
  return null;
}

/* ---------- Interpretador ---------- */

/** Perguntas sobre histórias e personagens não são comandos, mesmo citando palavras de comando. */
const KNOWLEDGE =
  /^(voce )?(sabe |pode |poderia |consegue )?(me )?(expli(?:c|qu)\w*|quem|por ?que|o que (e|sao|foi|era|aconteceu|houve|esta)\b|cont[ea]|fal[ea]|resum|faca (um |o )?resumo|qual (e|foi|era) (a |o )?(origem|poder|historia))/;

export async function runCommand(input: string, fromAI = false): Promise<Reply | null> {
  const raw = input.trim().replace(/^(ei|ol[aá]|oi|ok)?[,\s]*j\.?a\.?r\.?v\.?i\.?s\.?[\s,:!.]*/i, '');
  const t = fold(raw)
    .replace(/[?!.]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/,? ?(por favor|pfv?|por gentileza)$/, '')
    .trim();
  const { comics } = library.get();
  const open = findComic(reading.get().comicId);
  const api = reading.get().api;
  let m: RegExpMatchArray | null;

  if (!t || /^(oi|ola|bom dia|boa tarde|boa noite|e ai|hey)( jarvis)?$/.test(t)) {
    const l = lastRead();
    return {
      text: l && !l.finishedAt ? `Às ordens. Você parou na ${at(l)} de **${l.title}**.` : 'Às ordens. O que vamos ler?',
      actions: l && !l.finishedAt ? [{ label: 'Continuar', command: 'continuar de onde parei' }] : undefined,
    };
  }
  if (/^(ajuda|help|comandos)$|o que voce (sabe|pode|consegue)|quais (sao )?(os |seus )?comandos/.test(t))
    return {
      text: 'Alguns pedidos que atendo na hora, mesmo sem internet:\n- "Continue de onde parei"\n- "Quais quadrinhos ainda não terminei?"\n- "Procure Guerras Secretas"\n- "Mude para duas páginas"\n- "Vá para a página 12"\n- "Desative a animação"\n- "Organize minha biblioteca"\n- "Quanto espaço estou usando?"',
    };

  try {
    const r = await accountCommand(t);
    if (r) return r;
  } catch (e) {
    return { text: `Não consegui consultar sua conta. ${(e as Error).message}` };
  }

  // Dúvidas sobre o aplicativo.
  if (/^(voce )?(pode )?(me )?(como|expli(?:c|qu)\w*|o que e|o que sao|para que serve|qual a diferenca|quais (sao )?os (modos|efeitos|gestos))/.test(t)) {
    const about = TOPICS.find(([re]) => re.test(t));
    const appWords = /app|aplicativo|leitor|import|backup|instal|offline|zoom|gesto|flip|slide|animac|modo|configurac|ajuste|spoiler|cbr|cbz|virar|recap|retrospectiva|insight|nuvem|conta\b|\bapi\b/;
    if (about && appWords.test(t)) return about[1]();
  }
  if (KNOWLEDGE.test(t)) return null;

  /* Biblioteca */
  if (/nao (terminei|conclui|acabei)|inacabad|em andamento|pela metade|falta(m)? (terminar|ler)/.test(t)) {
    const going = sortComics(comics.filter((c) => statusOf(c) === 'lendo'), 'lidos');
    const fresh = comics.filter((c) => statusOf(c) === 'nova').length;
    if (!comics.length) return { text: NEW_READER, actions: importAction };
    if (!going.length)
      return { text: `Nenhuma leitura pela metade.${fresh ? ` Mas ${fresh === 1 ? 'há 1 HQ que você ainda não abriu' : `há ${fresh} HQs que você ainda não abriu`}.` : ' Tudo em dia. Impressionante.'}` };
    return {
      text: `${plural(going.length, 'leitura em andamento', 'leituras em andamento')}:\n${list(going, (c) => `${at(c)}, ${pct(c)}`)}${fresh ? `\n\nE ${plural(fresh, 'HQ ainda não aberta', 'HQs ainda não abertas')}.` : ''}`,
      actions: going.slice(0, 2).map(openAction),
    };
  }
  if (/(abr|continu|retom|volt|le(r|ia))\w*\b.*(ultim|onde (eu )?parei|leitura)|^continu(e|ar)( lendo)?$/.test(t)) {
    const c = lastRead();
    if (!c) return comics.length ? { text: 'Você ainda não começou nenhuma leitura.', actions: comics.slice(0, 2).map(openAction) } : { text: NEW_READER, actions: importAction };
    if (open?.id === c.id) return { text: `**${c.title}** já está aberta, na ${at(c)}.` };
    go('ler', c.id);
    return { text: `Abrindo **${c.title}** na ${at(c)}.` };
  }
  if ((m = t.match(/(?:qual|que) pagina|onde (?:eu )?parei|(?:meu )?progresso|quanto (?:falta|ja li)|percentual/)) && !/^(va|ir|pul|abr)/.test(t)) {
    const named = searchComics(t.replace(/.*(?:parei|progresso|falta|li|estou|pagina)\b/, ''))[0];
    if (/geral|total|biblioteca/.test(t) || (!named && /progresso/.test(t) && !open)) {
      if (!comics.length) return { text: NEW_READER, actions: importAction };
      const read = comics.reduce((n, c) => n + Math.round(progressOf(c) * c.pageCount), 0);
      const total = comics.reduce((n, c) => n + c.pageCount, 0);
      return {
        text: `Progresso geral: **${Math.round((read / total) * 100)}%**, ${read.toLocaleString('pt-BR')} de ${total.toLocaleString('pt-BR')} páginas. ${plural(comics.filter((c) => c.finishedAt).length, 'HQ concluída', 'HQs concluídas')} de ${comics.length}.`,
      };
    }
    const c = named ?? open ?? lastRead();
    if (!c) return { text: comics.length ? 'Você ainda não começou nenhuma leitura.' : NEW_READER };
    if (statusOf(c) === 'nova') return { text: `Você ainda não abriu **${c.title}**. São ${c.pageCount} páginas.`, actions: [openAction(c)] };
    const left = c.pageCount - c.lastPage - 1;
    return {
      text: c.finishedAt
        ? `Você concluiu **${c.title}**. A última página vista foi a ${c.lastPage + 1} de ${c.pageCount}.`
        : `Em **${c.title}** você está na ${at(c)}, com ${pct(c)}. ${left === 1 ? 'Falta 1 página' : `Faltam ${left} páginas`}.`,
      actions: open?.id === c.id ? undefined : [openAction(c)],
    };
  }
  if (/(quais|quant\w+|mostr\w*|list\w*).*(terminei|conclui|concluid|finaliz|ja li)/.test(t)) {
    const done = comics.filter((c) => c.finishedAt);
    if (/^mostr/.test(t)) showLibrary({ filter: 'concluidas' });
    return { text: done.length ? `${plural(done.length, 'HQ concluída', 'HQs concluídas')}:\n${list(done, (c) => `${c.pageCount} páginas`)}` : 'Nenhuma HQ concluída por enquanto.' };
  }
  if (/organiz|arrum/.test(t)) return organize();
  if ((m = t.match(/orden\w*.*?(nome|alfabet|recent|import|leitura|lid|progresso|tamanho)/))) {
    const key: SortKey = /nome|alfabet/.test(m[1]) ? 'nome' : /recent|import/.test(m[1]) ? 'recentes' : /leitura|lid/.test(m[1]) ? 'lidos' : (m[1] as SortKey);
    showLibrary({ sort: key });
    return { text: 'Biblioteca reordenada.' };
  }
  if (/(recentes|adicionad\w+ recentemente|ultimas? importa)/.test(t)) {
    const r = sortComics(comics, 'recentes').slice(0, 5);
    return r.length ? { text: `As mais recentes:\n${list(r, (c) => plural(c.pageCount, 'página', 'páginas'))}`, actions: r.slice(0, 2).map(openAction) } : { text: NEW_READER, actions: importAction };
  }
  if (/espaco|armazenamento/.test(t)) {
    const s = await storageInfo();
    const mine = comics.reduce((n, c) => n + c.sizeBytes, 0);
    return {
      text: `Seus quadrinhos ocupam **${formatBytes(mine)}**.${s?.quota ? ` O navegador ainda reserva até ${formatBytes(Math.max(0, s.quota - s.usage))} para o app.` : ''}${s && isLow(s) ? ' Está ficando apertado: vale excluir o que você já leu.' : ''}`,
      actions: [{ label: 'Ver maiores arquivos', command: 'ordenar por tamanho' }],
    };
  }
  if (/^(mostr\w*|quais|list\w*|ver|abr\w*).*favorit/.test(t)) {
    const fav = comics.filter((c) => c.favorite);
    showLibrary({ filter: 'favoritas' });
    return { text: fav.length ? `${plural(fav.length, 'favorita', 'favoritas')}:\n${list(fav, (c) => pct(c))}` : 'Você ainda não marcou favoritas.' };
  }
  if ((m = t.match(/^(desfavorit\w*|remov\w*.*favorit\w*|favorit\w*|marc\w* como favorit\w*|adicion\w*.*favorit\w*)\s*(.*)$/))) {
    const on = !/^(desf|remov)/.test(m[1]);
    const c = subject(m[2]);
    if (!c) return { text: 'Qual quadrinho?' };
    await setFavorite(c.id, on);
    return { text: on ? `**${c.title}** está nos favoritos.` : `**${c.title}** saiu dos favoritos.` };
  }

  /* Ações que alteram ou apagam: sempre com confirmação na tela, e nunca a pedido da IA */
  if ((m = t.match(/^(exclu\w*|apag\w*|delet\w*|renome\w*|reinici\w*|recomec\w*)\s*(.*)$/))) {
    if (fromAI) return null;
    const erase = /^(excl|apag|delet)/.test(m[1]);
    const c = erase ? (m[2] ? searchComics(m[2])[0] : undefined) : subject(m[2]);
    if (!c) return { text: erase ? 'Diga o nome do quadrinho que devo excluir. Não apago nada por adivinhação.' : 'Não encontrei esse quadrinho.' };
    if (erase) return { text: (await askDelete([c.id])) ? `**${c.title}** foi excluída.` : 'Nada foi excluído.' };
    if (/^renom/.test(m[1])) {
      await askRename(c.id);
      return { text: `Nome atual: **${findComic(c.id)?.title}**.` };
    }
    const done = await askRestart(c.id);
    if (done && open?.id === c.id) api?.goto(0);
    return { text: done ? `**${c.title}** voltou para a página 1.` : 'Leitura mantida como estava.' };
  }

  /* Leitor */
  if (/^((mud|troc|us|coloc|ativ|quero|modo|ver|mostr)\w* .*)?(duas paginas|paginas? duplas?|lado a lado|modo duplo)/.test(t)) return set({ reading: 'double' }, 'Duas páginas lado a lado.');
  if (/^((mud|troc|us|coloc|ativ|quero|modo|ver|mostr)\w* .*)?(uma pagina|pagina unica|pagina simples|1 pagina)/.test(t)) return set({ reading: 'single' }, 'Uma página por vez.');
  if (/rolagem|scroll|modo vertical/.test(t)) return set({ reading: 'scroll' }, 'Rolagem vertical contínua ativada.');
  if (/(modo|leitura) automatic/.test(t)) return set({ reading: 'auto' }, 'Modo automático: uma página em pé, duas deitado.');
  if (/(desativ|deslig|tir|remov|par[ae])\w*.*(animac|efeito)|sem animac/.test(t)) return set({ animations: false }, 'Animações desativadas. Eficiente, ainda que menos dramático.');
  if (/(ativ|lig|volt|com)\w*.*animac/.test(t)) return set({ animations: true }, 'Animações ativadas.');
  if (/(mais |muito )?(rapid|veloz|aceler)/.test(t) && /animac|virada|flip|pagina|efeito|velocidade/.test(t))
    return set({ flipSpeed: Math.min(2, settings.get().flipSpeed + 0.25) }, 'Virada mais rápida.');
  if (/(mais |muito )?(lent|devagar|desaceler)/.test(t) && /animac|virada|flip|pagina|efeito|velocidade/.test(t))
    return set({ flipSpeed: Math.max(0.5, settings.get().flipSpeed - 0.25) }, 'Virada mais lenta.');
  if (/page ?flip|folhear|(virada|efeito) 3d/.test(t)) return set({ transition: 'flip', animations: true }, 'Page Flip 3D ativado.');
  if (/(efeito|modo|transicao|virada|us\w+|mud\w+).*(slide|desliz)/.test(t)) return set({ transition: 'slide', animations: true }, 'Efeito slide ativado.');
  if (/(efeito|modo|transicao|virada|us\w+|mud\w+).*instantan/.test(t)) return set({ transition: 'instant' }, 'Troca instantânea ativada.');
  if ((m = t.match(/ajust\w*.*(largura|altura|tela)/))) return set({ fit: m[1] === 'largura' ? 'width' : m[1] === 'altura' ? 'height' : 'screen' }, `Página ajustada à ${m[1]}.`);
  if (/(sai|desativ|fech|tir)\w*.*tela cheia/.test(t)) return { text: (await setFullscreen(false)) ? 'Tela cheia desativada.' : 'Não consegui sair da tela cheia.' };
  if (/tela cheia|fullscreen/.test(t)) return { text: (await setFullscreen(true)) ? 'Tela cheia ativada.' : 'O navegador não permitiu a tela cheia. Use o botão no leitor.' };
  if (/(sem distrac|modo foco|modo imersivo)/.test(t)) return set({ focusMode: !/desativ|sai|tir/.test(t) }, /desativ|sai|tir/.test(t) ? 'Modo sem distrações desativado.' : 'Modo sem distrações ativado. Toque no centro da página para ver os controles.');

  if ((m = t.match(/^(?:(?:va|ir|vai|pul\w*|salt\w*|abr\w*|mud\w*|volt\w*|avanc\w*)\b.*)?\bpagina (?:numero )?(\d+)$/))) {
    const c = open ?? lastRead();
    if (!c) return { text: 'Abra um quadrinho primeiro.' };
    const n = Number(m[1]);
    if (n < 1 || n > c.pageCount) return { text: `**${c.title}** vai da página 1 à ${c.pageCount}.` };
    if (!open || !api) return { text: 'Abra o quadrinho primeiro e eu levo você até lá.', actions: [openAction(c)] };
    api.goto(n - 1);
    return { text: `Página ${n}.` };
  }
  if (/^((va|ir|vai|abr\w*|l\w+) (para )?(a )?)?proxima (edicao|hq|revista)|^continu\w* a serie/.test(t)) {
    const c = open ?? lastRead();
    const n = c && nextIssue(c);
    if (!n) return { text: c ? `Não encontrei uma edição seguinte de **${parseSeries(c.title).series}** na biblioteca.` : 'Abra um quadrinho primeiro.' };
    go('ler', n.id);
    return { text: `Abrindo **${n.title}**.` };
  }
  if (/^((va|ir|vai) (para )?(a )?)?proxima( pagina)?$|^(avanc\w*|vir\w*)( (a |uma )?pagina)?$/.test(t)) {
    if (!api) return { text: 'Nenhum quadrinho aberto.' };
    api.next();
    return { text: 'Avançando.' };
  }
  if (/^((va|ir|volt\w*) (para )?(a )?)?(pagina )?anterior$|^((va|volt\w*) )?(para )?(a )?pagina anterior$|^volt\w*( (a |uma )?pagina)?$/.test(t)) {
    if (!api) return { text: 'Nenhum quadrinho aberto.' };
    api.prev();
    return { text: 'Voltando.' };
  }
  if (/zoom|ampli/.test(t) && api) {
    if (/(tir|remov|sem|diminu|reduz|normal)/.test(t)) api.resetZoom();
    else api.zoom(1.6);
    return { text: 'Zoom ajustado.' };
  }
  if (/^(fech\w*|sai\w*)( (a |o |da )?(hq|leitura|leitor|quadrinho))?$/.test(t) && open) {
    back();
    return { text: `Leitura salva na ${at(findComic(open.id)!)}.` };
  }

  /* Navegação e preferências */
  if (/^(import\w*|adicion\w*)( .*)?$/.test(t)) {
    ui.set({ importOpen: true });
    return { text: 'Escolha os arquivos na janela de importação.' };
  }
  if (/^((va|ir|abr\w*|mostr\w*|ver|volt\w*).*)?\bbiblioteca$/.test(t)) return showLibrary({}), { text: 'Biblioteca aberta.' };
  if (/^((va|ir|abr\w*|mostr\w*|ver).*)?\b(meu )?perfil$/.test(t)) return go('perfil'), { text: 'Perfil aberto.' };
  if (/^((va|ir|abr\w*|mostr\w*|ver).*)?\b(feed|social|amigos)$/.test(t)) return social.set({ tab: /amigos/.test(t) ? 'amigos' : 'feed' }), go('social'), { text: 'Social aberto.' };
  if (!fromAI && /^(entrar|criar|fazer login)( na| uma| em uma| no)?( minha)?( conta)?$/.test(t)) return go('entrar'), { text: 'Abrindo a entrada da conta.' };
  if (/^((va|ir|abr\w*|mostr\w*|ver).*)?\bhistorico$/.test(t)) return go('historico'), { text: 'Histórico aberto.' };
  if (/^((va|ir|abr\w*|mostr\w*|ver).*)?\b(configurac\w*|ajustes)$/.test(t)) return go('ajustes'), { text: 'Ajustes abertos.' };
  if (/^((va|ir|abr\w*|volt\w*).*)?\b(inicio|painel|dashboard|tela inicial)$/.test(t)) return go('inicio'), { text: 'De volta ao início.' };
  if (/\btema\b/.test(t)) {
    if (/oled|preto/.test(t)) return set({ theme: 'oled' }, 'Tema Preto OLED aplicado.');
    if (/blindagem|vermelho|armadura/.test(t)) return set({ theme: 'blindagem' }, 'Tema Blindagem aplicado.');
    if (/neon|grafite|padrao/.test(t)) return set({ theme: 'grafite' }, 'Tema Neon aplicado.');
    return { text: 'Há três temas: Neon, Preto OLED e Blindagem.', actions: [{ label: 'Neon', command: 'tema neon' }, { label: 'Preto OLED', command: 'tema oled' }, { label: 'Blindagem', command: 'tema blindagem' }] };
  }
  if (!fromAI && (m = raw.match(/^(?:me cham[ea] de|meu nome [ée]|pode me chamar de)\s+([\p{L} .'-]{2,40})/iu))) {
    const name = m[1].trim().replace(/[.!]+$/, '');
    return set({ userName: name }, `Registrado, ${name}.`);
  }

  /* Abrir e procurar por nome */
  if ((m = t.match(/^(?:quero ler|vamos ler|abr\w*|le(?:ia|r)|inici\w*|comec\w*)\s+(.+)$/))) {
    const found = searchComics(m[1]);
    if (!found.length) return { text: comics.length ? `Não encontrei "${m[1]}" na sua biblioteca.` : NEW_READER, actions: comics.length ? [{ label: 'Ver biblioteca', command: 'abrir biblioteca' }] : importAction };
    const exact = found.find((c) => fold(c.title) === m![1]) ?? found[0];
    go('ler', exact.id);
    return { text: `Abrindo **${exact.title}**${exact.lastReadAt ? ` na ${at(exact)}` : ''}.` };
  }
  if ((m = t.match(/^(?:me ajud\w* a )?(?:procur\w*|busc\w*|encontr\w*|ach\w*|localiz\w*|cade|onde esta|(?:eu )?tenho)\s+(?:por )?(.+)$/))) {
    const found = searchComics(m[1]);
    if (!found.length) return { text: comics.length ? `Nada parecido com "${m[1]}" na sua biblioteca.` : NEW_READER };
    return {
      text: found.length === 1 ? `Encontrei **${found[0].title}**: ${statusOf(found[0]) === 'nova' ? 'ainda não lida' : at(found[0])}.` : `Encontrei ${found.length}:\n${list(found, (c) => (statusOf(c) === 'nova' ? 'não lida' : at(c)))}`,
      actions: found.slice(0, 3).map(openAction),
    };
  }
  if (/quant\w+ (hqs?|quadrinhos)/.test(t)) return { text: `${plural(comics.length, 'quadrinho', 'quadrinhos')} na biblioteca.` };
  return null;
}

/** Sugestões de acordo com a tela. */
export function suggestions(aiReady: boolean): string[] {
  const open = findComic(reading.get().comicId);
  if (open)
    return [
      ...(aiReady ? ['Faça um resumo do que aconteceu até aqui'] : []),
      'Quanto tempo falta para terminar?',
      settings.get().reading === 'double' ? 'Mude para uma página' : 'Mude para duas páginas',
      currentPage() > 0 ? 'Vá para a página 1' : 'Ajuste à largura',
    ];
  if (!library.get().comics.length) return ['Como importar arquivos?', 'O que você sabe fazer?', 'Como funciona o page flip?'];
  return [
    'Resumo do dia',
    'O que eu leio agora?',
    'Tenho 20 minutos',
    settings.get().webKnowledge || aiReady ? 'Quem é o Doutor Destino?' : 'Quais quadrinhos ainda não terminei?',
    'O que você sabe fazer?',
  ];
}
