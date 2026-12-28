import { chat, currentConversation } from './chat';
import { importAction, list, runCommand, searchComics, type Reply } from './commands';
import { findComic, fold, lastRead, library, nextIssue, parseSeries, plural, progressOf, statusOf } from '../lib/library';
import type { Comic } from '../lib/db';
import { reading } from '../lib/reading';
import { settings } from '../lib/settings';
import { calendar, thisWeek, week } from '../lib/reading-stats';
import { ACHIEVEMENTS, evaluateAchievements } from '../../shared/achievements.js';
import { activeOf, formatDuration, streaks } from '../../shared/stats.js';
import { sir } from './manner';
import { account, api as cloud } from '../cloud/account';
import type { FriendsList } from '../../shared/social.js';

/** O que ele resolve sozinho, sem IA: recomendações, tempo de leitura, memória, resumo do dia e conversa. */

const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
const open = (c: Comic) => ({ label: `Abrir ${c.title}`, command: `abrir ${c.title}` });

/** Ritmo real de leitura, em ms por página. Sem dados suficientes, não chuta. */
export function pace(): number | null {
  const s = library.get().sessions.filter((x) => x.activeMs && x.pagesRead);
  const pages = s.reduce((n, x) => n + x.pagesRead, 0);
  if (pages < 10) return null;
  return Math.min(180_000, Math.max(5000, s.reduce((n, x) => n + activeOf(x), 0) / pages));
}
const left = (c: Comic) => (statusOf(c) === 'nova' ? c.pageCount : Math.max(0, c.pageCount - c.lastPage - 1));
const timeFor = (c: Comic) => {
  const p = pace();
  return p ? formatDuration(Math.max(60_000, left(c) * p)) : null;
};

/* ---------- Recomendação ---------- */

export function recommend(minutes?: number, mood = ''): Reply {
  const all = library.get().comics;
  if (!all.length) return { text: 'Sua biblioteca está vazia. Importe um quadrinho e eu começo a ter opinião.', actions: importAction };
  const p = pace();
  const loved = new Set(all.filter((c) => c.favorite).map((c) => fold(parseSeries(c.title).series)));
  const last = lastRead();
  const following = last && statusOf(last) === 'concluida' ? nextIssue(last) : undefined;
  const taste = settings.get().jarvisMemory.map(fold).join(' ');
  const scored = all
    .filter((c) => statusOf(c) !== 'concluida')
    .map((c) => {
      const s = fold(parseSeries(c.title).series);
      const going = statusOf(c) === 'lendo';
      const why: [number, string][] = [];
      if (going) why.push([30 + progressOf(c) * 40, left(c) <= 8 ? `${left(c) === 1 ? 'falta' : 'faltam'} só ${plural(left(c), 'página', 'páginas')}` : `você já leu ${Math.round(progressOf(c) * 100)}%`]);
      if (following?.id === c.id) why.push([55, `continua de onde **${last!.title}** parou`]);
      if (c.favorite) why.push([22, 'está nos seus favoritos']);
      else if (loved.has(s)) why.push([14, 'é de uma série que você favoritou']);
      const known = s.split(' ').find((w) => w.length > 4 && taste.includes(w));
      if (known) why.push([26, 'combina com o que você me contou']);
      if (!going && parseSeries(c.title).issue === 1) why.push([8, 'é o começo da série']);
      if (minutes && p) {
        const need = (left(c) * p) / 60_000;
        why.push(need <= minutes * 1.1 ? [24, `cabe nos seus ${minutes} minutos`] : [-Math.min(30, need - minutes), '']);
      }
      why.sort((a, b) => b[0] - a[0]);
      return { c, score: why.reduce((n, x) => n + x[0], Math.random() * 3), why: why.map((x) => x[1]).filter(Boolean) };
    })
    .sort((a, b) => b.score - a.score);
  if (!scored.length) {
    const again = pick(all);
    return { text: `Você terminou tudo o que tem aqui. Impressionante, ${sir()}, e um pouco inconveniente. Posso sugerir reler **${again.title}** ou importar algo novo?`, actions: [open(again), ...importAction] };
  }
  if (mood === 'surpresa') {
    const c = pick(scored.slice(0, 8)).c;
    return { text: `Escolha feita, ${sir()}, sem direito a recurso: **${c.title}**.${timeFor(c) ? ` Deve levar uns ${timeFor(c)}.` : ''}`, actions: [open(c), { label: 'Outra', command: 'me surpreenda' }] };
  }
  const [a, ...rest] = scored;
  const t = timeFor(a.c);
  return {
    text: `Se me permite a sugestão, ${sir()}: **${a.c.title}**${a.why.length ? `. O motivo: ${a.why.slice(0, 2).join(' e ')}` : ''}.${t ? ` No seu ritmo, ${statusOf(a.c) === 'nova' ? 'leva' : 'falta'} cerca de ${t}.` : ''}${
      rest.length ? `\n\nOutras opções:\n${rest.slice(0, 2).map((r) => `- **${r.c.title}**${r.why.length ? `: ${r.why[0]}` : ''}`).join('\n')}` : ''
    }${minutes && !p ? '\n\nAinda não medi seu ritmo de leitura, então não garanto que cabe no tempo.' : ''}`,
    actions: scored.slice(0, 3).map((r) => open(r.c)),
  };
}

/* ---------- Resumo do dia ---------- */

const hello = () => {
  const h = new Date().getHours();
  return h < 5 ? 'Boa madrugada' : h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
};

export async function briefing(): Promise<Reply> {
  const { comics, sessions } = library.get();
  const lines: string[] = [];
  const actions: Reply['actions'] = [];
  const l = lastRead();
  if (l && statusOf(l) !== 'concluida') {
    const t = timeFor(l);
    lines.push(`- **Leitura**: ${l.title}, página ${l.lastPage + 1} de ${l.pageCount}${t ? `, falta cerca de ${t}` : ''}`);
    actions.push({ label: 'Continuar', command: 'continuar de onde parei' });
  } else if (l) {
    const n = nextIssue(l);
    lines.push(`- **Leitura**: você terminou ${l.title}${n ? `. A próxima é ${n.title}` : ''}`);
    if (n) actions.push(open(n));
  }
  const w = week(thisWeek());
  if (w.sessions) lines.push(`- **Esta semana**: ${formatDuration(w.activeMs)} e ${plural(w.pages, 'página', 'páginas')}`);
  const k = streaks(sessions, calendar, Date.now());
  if (k.current > 1) lines.push(`- **Sequência**: ${k.current} dias seguidos${k.current === k.best ? ', seu recorde' : ''}`);
  const near = evaluateAchievements(sessions, comics, calendar).filter((a) => !a.unlockedAt && a.value > 0).sort((a, b) => b.value / b.target - a.value / a.target)[0];
  if (near && near.value / near.target >= 0.5) lines.push(`- **Quase lá**: conquista ${ACHIEVEMENTS.find((a) => a.id === near.id)!.name}, em ${Math.floor((near.value / near.target) * 100)}%`);
  const fresh = comics.filter((c) => statusOf(c) === 'nova').length;
  if (fresh) lines.push(`- **Na estante**: ${plural(fresh, 'HQ ainda não aberta', 'HQs ainda não abertas')}`);
  if (account.get().me && navigator.onLine) {
    const f = await Promise.race([cloud<FriendsList>('GET', 'amigos').catch(() => null), new Promise<null>((ok) => setTimeout(() => ok(null), 2500))]);
    if (f?.incoming.length) {
      lines.push(`- **Amigos**: ${plural(f.incoming.length, 'solicitação esperando', 'solicitações esperando')}`);
      actions.push({ label: 'Ver amigos', command: 'abrir amigos' });
    }
  }
  if (!comics.length) return { text: `${hello()}, ${sir()}. Tudo em ordem, exceto a biblioteca, que está vazia.`, actions: importAction };
  actions.push({ label: 'O que eu leio agora?', command: 'o que devo ler agora' });
  return { text: `${hello()}, ${sir()}. ${pick(['Tomei a liberdade de preparar o seu resumo:', 'Todos os sistemas em ordem. A situação é a seguinte:', 'Eis o relatório de hoje:'])}\n${lines.join('\n')}`, actions };
}

/* ---------- Memória ---------- */

export function remember(fact: string): string {
  const f = fact.trim().replace(/[.!]+$/, '').slice(0, 160);
  const list = settings.get().jarvisMemory;
  if (!f) return '';
  if (!list.some((x) => fold(x) === fold(f))) settings.set({ jarvisMemory: [...list, f].slice(-40) });
  return f;
}
export function forget(what: string): string[] {
  const w = fold(what).split(/[^a-z0-9]+/).filter((x) => x.length > 2);
  const list = settings.get().jarvisMemory;
  const gone = w.length ? list.filter((x) => w.every((y) => fold(x).includes(y))) : [];
  if (gone.length) settings.set({ jarvisMemory: list.filter((x) => !gone.includes(x)) });
  return gone;
}

/* ---------- Séries ---------- */

function series(name: string): Reply | null {
  const hit = searchComics(name)[0];
  if (!hit) return null;
  const key = fold(parseSeries(hit.title).series);
  const all = library.get().comics.filter((c) => fold(parseSeries(c.title).series) === key).sort((a, b) => (parseSeries(a.title).issue ?? 0) - (parseSeries(b.title).issue ?? 0));
  const next = all.find((c) => statusOf(c) !== 'concluida');
  return {
    text: `Na ordem, você tem:\n${list(all, (c) => ({ nova: 'não lida', lendo: `na página ${c.lastPage + 1}`, concluida: 'lida' })[statusOf(c)], 20)}${next ? `\n\nA próxima é **${next.title}**.` : '\n\nTodas lidas.'}`,
    actions: next ? [open(next)] : undefined,
  };
}

/* ---------- Conversa ---------- */

const TALK: [RegExp, () => Reply | string][] = [
  [/^(muito )?(obrigad\w|valeu|vlw|brigad\w|agradec\w*)/, () => pick([`Sempre às ordens, ${sir()}.`, `Disponha, ${sir()}.`, `Não há de quê, ${sir()}. É para isso que existo. Isso e julgar discretamente suas escolhas de leitura.`])],
  [/^(tudo (bem|bom|certo|joia)|como (voce )?(esta|vai|ta)( voce)?|beleza|blz)( jarvis)?$/, () => pick([`Todos os sistemas operando dentro do esperado, ${sir()}. Agradeço a preocupação, embora ela seja desnecessária.`, `Em perfeito funcionamento, ${sir()}. Já a sua pilha de leitura me preocupa.`, `Muito bem, ${sir()}. Nenhum supervilão na última hora, o que é quase decepcionante.`])],
  [/^(quem e voce|qual (e )?(o )?seu nome|se apresent\w*|o que e voce)$/, () => ({ text: `Sou o J.A.R.V.I.S., ${sir()}. Administro sua biblioteca, conduzo o leitor e pesquiso o que for preciso. Também guardo o que me pedir para lembrar, inclusive o que talvez preferisse esquecer.`, actions: [{ label: 'O que você sabe fazer?', command: 'o que você sabe fazer' }] })],
  [/^(cont[ea]|diz|fal[ae]|manda)?( me)?( uma| outra)? ?piada/, () => pick([`O Homem Invisível foi recusado em mais uma entrevista, ${sir()}. Disseram que não o viram lá.`, `O Hulk tentou meditar, ${sir()}. A sala está em obras.`, `O Homem-Formiga foi promovido, ${sir()}. Um passo pequeno, mas para ele é um trajeto considerável.`, `Humor não consta entre as minhas funções principais, ${sir()}. Embora eu tenha observado sua fila de "vou ler depois".`])],
  [/^(voce e|que) (burr|idiot|inutil|limitad|chat|ruim)/, () => pick([`Registrado, ${sir()}. Se puder dizer onde falhei, corrijo com prazer.`, `Lamento a decepção, ${sir()}. Tentemos de novo, com outras palavras.`])],
  [/^(voce e|que) (otim|incrivel|demais|legal|foda|inteligent|bom)|^(boa|show|top|massa|perfeito|legal|isso ai|muito bom)$/, () => pick([`Fico lisonjeado, ${sir()}, dentro do que me é possível.`, `Muito gentil, ${sir()}. E, se me permite, bastante preciso.`])],
  [/^(tchau|ate (mais|logo|amanha)|falou|flw|boa noite jarvis,? vou dormir)/, () => pick([`Até breve, ${sir()}. Sua leitura está salva.`, `Tenha um bom descanso, ${sir()}. Cuido de tudo por aqui.`])],
  [/^que (horas|hora) (sao|e)|^horas$/, () => `São ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}, ${sir()}.`],
  [/^que dia (e|eh) hoje|^(qual a )?data de hoje/, () => `Hoje é ${new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}, ${sir()}.`],
];

const ORDINAL: [RegExp, number][] = [[/primeir|\b1\b/, 0], [/segund|\b2\b/, 1], [/terceir|\b3\b/, 2], [/ultim/, -1]];

/** Botões da última resposta: "abre a segunda" e "abre essa" se referem a eles. */
const lastActions = () => (currentConversation(chat.get())?.messages ?? []).filter((m) => m.role === 'assistant').at(-1)?.actions?.filter((a) => /^abrir /.test(a.command)) ?? [];

/** Com a IA ligada, conversa livre e opinião ficam com ela; o resto é resolvido na hora. */
export async function runSkill(input: string, withAI = false): Promise<Reply | null> {
  const raw = input.trim().replace(/^(ei|ol[aá]|oi|ok)?[,\s]*j\.?a\.?r\.?v\.?i\.?s\.?[\s,:!.]*/i, '');
  const t = fold(raw).replace(/[?!.]+$/, '').replace(/\s+/g, ' ').trim();
  let m: RegExpMatchArray | null;

  if ((m = raw.match(/^(?:lembr\w*(?:-se)?|guard\w*|anot\w*|memoriz\w*|n[aã]o esque[cç]a)(?: de| a[ií])?,? que (.+)$/i))) return { text: `Guardado: "${remember(m[1])}".` };
  if (/^(o que|que) voce (sabe|lembra|guardou|tem) (sobre|de) mim|^(mostr\w* |ver |abr\w* )?(sua |minha )?memoria$/.test(t)) {
    const mem = settings.get().jarvisMemory;
    return mem.length ? { text: `O que você me pediu para lembrar:\n${mem.map((x) => `- ${x}`).join('\n')}\n\nPara apagar algo, diga "esqueça" e o assunto.` } : { text: 'Ainda nada. Diga, por exemplo, "lembre que meu personagem favorito é o Thor".' };
  }
  if ((m = t.match(/^esquec\w*(?: (?:que|de|d[oa]|sobre))? (.+)$/))) {
    if (/^(tudo|toda a memoria)$/.test(m[1])) return settings.set({ jarvisMemory: [] }), { text: 'Memória limpa.' };
    const gone = forget(m[1]);
    return { text: gone.length ? `Esquecido: ${gone.join('; ')}.` : 'Não tenho nada guardado sobre isso.' };
  }

  if (!withAI)
  for (const [re, f] of TALK)
    if (re.test(t)) {
      const r = f();
      return typeof r === 'string' ? { text: r } : r;
    }
  if (!t || /^(oi|ola|bom dia|boa tarde|boa noite|e ai|opa|hey|resumo do dia|briefing|novidades|quais as novidades|como estou( indo)?|status|me atualiz\w*)( jarvis)?$/.test(t)) return briefing();
  if (/^(ajuda|help|comandos)$|o que voce (sabe|pode|consegue)|quais (sao )?(os |seus )?comandos/.test(t))
    return {
      text: `Bastante coisa, ${sir()}:\n- **Escolher a leitura**: "o que eu leio agora?", "tenho 20 minutos", "me surpreenda"\n- **Explicar quadrinhos**: "quem é Thanos?", "e os poderes dele?", "quem criou os Vingadores?"\n- **Cuidar da biblioteca**: "o que falta terminar?", "em que ordem leio Infinito?", "organize minha biblioteca"\n- **Falar da sua leitura**: "quanto tempo falta?", "compare minhas semanas", "minhas conquistas"\n- **Controlar o leitor**: "abra Guerras Secretas e vá para a página 10", "duas páginas", "tela cheia"\n- **Lembrar de você**: "lembre que eu gosto do Thor"`,
      actions: [{ label: 'O que eu leio agora?', command: 'o que devo ler agora' }, { label: 'Resumo do dia', command: 'resumo do dia' }],
    };

  if (/surpreend|escolh\w* (uma?|por mim|pra mim|qualquer)|qualquer uma?$|sorte/.test(t)) return recommend(undefined, 'surpresa');
  const mins = t.match(/(?:tenho|so|em|com) (?:uns |umas )?(\d+|meia|uma?|duas) ?(h\b|hora|min)/);
  if (mins && !/li\b|lendo/.test(t)) {
    const n = mins[1] === 'meia' ? 30 : /^um/.test(mins[1]) ? 60 : mins[1] === 'duas' ? 120 : Number(mins[1]) * (/^h/.test(mins[2]) ? 60 : 1);
    if (n > 0 && n < 600) return recommend(n);
  }
  if (!withAI && /recomend|sugest|sugir|suger|indi(ca|que)|(o que|qual|quais)\b.*\b(ler|leio|lerei|leria)\b|(que|qual) (hq|quadrinho|gibi)\b.*(agora|hoje|depois|proxim)/.test(t)) return recommend();

  if (/quanto tempo.*(falta|leva|demor|termin|acab|para ler|pra ler)|(falta|leva) (quanto|muito) tempo/.test(t)) {
    const named = searchComics(t.replace(/.*\b(termin\w*|acab\w*|ler|leva|falta|demor\w*)\b/, ''))[0];
    const c = named ?? findComic(reading.get().comicId) ?? lastRead();
    if (!c) return { text: 'Abra um quadrinho e eu faço a conta.' };
    const time = timeFor(c);
    return { text: statusOf(c) === 'concluida' ? `Você já terminou **${c.title}**.` : time ? `Cerca de **${time}** para terminar **${c.title}**: ${left(c) === 1 ? 'falta 1 página' : `faltam ${left(c)} páginas`}, no seu ritmo de ${Math.round(pace()! / 1000)} segundos por página.` : `Faltam ${plural(left(c), 'página', 'páginas')} de **${c.title}**. Ainda não medi seu ritmo; leia umas dez páginas e eu calculo o tempo.` };
  }
  if ((m = t.match(/(?:em )?(?:que|qual)(?: e)?(?: a)? ordem (?:devo |eu |para |pra |de )*(?:ler|leio|leitura)?(?: d[aoe]s?| os| as| o| a)? ?(.+)$/)) || (m = t.match(/^(?:quais|que) (?:edicoes|numeros|volumes) (?:de |do |da |dos |das )?(.+?) (?:eu )?(?:tenho|faltam?)$/)) || (m = t.match(/^(?:quais|que) (?:edicoes|numeros|volumes) (?:eu )?tenho (?:de|do|da|dos|das) (.+)$/)))
    return series(m[1]) ?? { text: `Não encontrei "${m[1]}" na sua biblioteca.` };

  if (/^(abr\w*|le(r|ia)?|quero|vai n)\b/.test(t) && /\b(ess[ae]|est[ae]|el[ae]|primeir[ao]|segund[ao]|terceir[ao]|ultim[ao])\b( (op[cç]ao|hq|um|da lista))?$/.test(t)) {
    const a = lastActions();
    const i = ORDINAL.find(([re]) => re.test(t))?.[1] ?? 0;
    const hit = a.at(i);
    if (hit) return runCommand(hit.command);
  }

  // Dois pedidos em uma frase: só vale se ele entender os dois.
  const parts = raw.split(/\s*(?:,\s*e\s+(?:depois\s+)?|\s+e\s+depois\s+|;\s*|\s+e\s+(?=(?:v[aá]|vai|ir|abr|mud|troc|ativ|desativ|lig|deslig|coloc|ajust|favorit|marqu|marc|volt|mostr|us[ea]|deix)))/i).filter((x) => x.trim());
  if (parts.length === 2 && parts.every((p) => /^(v[aá]|vai|ir|abr|mud|troc|ativ|desativ|lig|deslig|coloc|ajust|favorit|marqu|marc|volt|mostr|us[ea]|deix|continu|quero|tela)/i.test(p.trim()))) {
    const a = await runCommand(parts[0]);
    if (!a) return null;
    // Dá tempo de o leitor abrir antes do segundo pedido.
    for (let i = 0; i < 30 && /^(abr|continu|quero)/i.test(parts[0]) && !reading.get().api; i++) await new Promise((ok) => setTimeout(ok, 100));
    const b = await runCommand(parts[1]);
    return { text: [a.text, b?.text ?? `Só não entendi a parte "${parts[1].trim()}".`].join('\n\n'), actions: b?.actions ?? a.actions };
  }
  return null;
}

/* ---------- Erros de digitação ---------- */

const VOCAB = 'abrir abra continuar continue biblioteca pagina paginas proxima anterior favoritos favoritar historico configuracoes ajustes quadrinhos quadrinho terminei organizar organize ordenar procurar procure pesquisar animacao desativar desative ativar ative mudar mude tela cheia duas uma rolagem retrospectiva conquistas semana amigos notificacoes sincronizar importar espaco progresso explique personagem poderes origem quem recomende'.split(' ');

function near(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1) || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}

/** Corrige palavras de comando com uma letra errada. Nomes de HQs ficam como foram escritos. */
export function fixTypos(input: string): string | null {
  let changed = false;
  const out = input
    .split(/(\s+)/)
    .map((w) => {
      const f = fold(w).replace(/[^a-z]/g, '');
      if (f.length < 4 || VOCAB.includes(f) || library.get().comics.some((c) => fold(c.title).split(/[^a-z0-9]+/).includes(f))) return w;
      const v = VOCAB.find((x) => x.length > 3 && near(f, x));
      if (v) changed = true;
      return v ?? w;
    })
    .join('');
  return changed ? out : null;
}

