import { platform } from '../lib/platform';
import { reading } from '../lib/reading';
import { findComic, fold, library, parseSeries, statusOf } from '../lib/library';
import { settings } from '../lib/settings';
import type { Reply } from './commands';

/** Conhecimento aberto: responde com a Wikipédia, com ou sem IA. Só o termo pesquisado sai do aparelho. */

export type Facet = 'geral' | 'criador' | 'aparicao' | 'poderes' | 'origem' | 'inimigos' | 'equipe';
export interface Article {
  title: string;
  url: string;
  lang: 'pt' | 'en';
  intro: string;
  body: string;
}

const OF = '(?:de|do|da|dos|das)';
const ART = '(?:(?:o|a|os|as|um|uma|esse|essa|este|esta) )?';
const LEADS: [RegExp, Facet][] = [
  [new RegExp(`^quem (?:criou|inventou|escreveu|desenhou|fez) ${ART}`), 'criador'],
  [new RegExp(`^(?:quem sao |quais (?:sao )?|qual )(?:os |o |a )?(?:criador(?:es)?|autor(?:es)?|roteirista|desenhista) ${OF} `), 'criador'],
  [new RegExp(`^(?:me )?(?:quais (?:sao )?|que |conte |fale (?:sobre )?|explique )?(?:os |as )?(?:super ?)?(?:poderes|habilidades) (?:tem |${OF} )${ART}`), 'poderes'],
  [new RegExp(`^(?:me )?(?:qual (?:e |foi )?|conte |fale (?:sobre )?|explique )?a? ?(?:origem|historia) ${OF} `), 'origem'],
  [new RegExp(`^(?:qual (?:e |foi )?|quando foi )?(?:a )?primeira (?:aparicao|vez|edicao) ${OF} `), 'aparicao'],
  [new RegExp(`^quando (?:surgiu|surgiram|apareceu|estreou|saiu|nasceu|foi (?:criad|lancad|publicad)[oa]) ${ART}`), 'aparicao'],
  [new RegExp(`^(?:quais|quem|que) (?:sao )?(?:os )?(?:principais )?(?:inimigos|viloes) ${OF} `), 'inimigos'],
  [new RegExp(`^(?:quais|quem|que) (?:sao |faz(?:em)? parte )?(?:os )?(?:membros|integrantes)? ?${OF} `), 'equipe'],
  [new RegExp(`^(?:quem|qual) (?:e|sao|foi|foram|era|eram) ${ART}`), 'geral'],
  [new RegExp(`^(?:o )?que (?:e|sao|foi|foram|era|significa) ${ART}`), 'geral'],
  [new RegExp(`^(?:me )?(?:expli(?:c|qu)\\w*|cont[ea]|fal[ea]|falar|dig[ao]|descrev\\w+)(?: me)?(?: mais| um pouco)*(?: sobre| ${OF}| quem (?:e|sao|foi)| o que (?:e|sao|foi))* ${ART}`), 'geral'],
  [/^(?:pesquis\w*|(?:busqu?\w*|procur\w*) (?:na )?(?:web|internet|wikipedia))(?: (?:na )?(?:web|internet|wikipedia))?(?: por| sobre)? /, 'geral'],
];
const FOLLOW: [RegExp, Facet][] = [
  [/poder|habilidade/, 'poderes'],
  [/origem|historia/, 'origem'],
  [/criou|criador|autor|escreveu|desenhou/, 'criador'],
  [/primeira|surgiu|apareceu|quando/, 'aparicao'],
  [/inimig|vila|viloes/, 'inimigos'],
  [/membro|integrant|equipe/, 'equipe'],
];
/** Perguntas sobre a cena ou o aplicativo não são assunto de enciclopédia. */
const NOT_TOPIC = /\b(ness[ae]s?|nest[ae]s?|dess[ae]s?|dest[ae]s?|pagina|cena|quadr(o|inho aberto)|ate aqui|ate agora|minha|meu|meus|minhas|app|aplicativo|voce|jarvis|spoiler|nuvem|conta|backup|page ?flip|recap|insights?)\b/;

let last: { topic: string } | null = null;

/** Entende sobre quem ou o que é a pergunta, inclusive "e os poderes dele?". */
export function parseQuestion(input: string): { topic: string; facet: Facet } | null {
  const raw = input
    .normalize('NFC')
    .replace(/[?!.]+\s*$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:voc[eê]|vc) )?(?:sabe|pode|poderia|consegue)(?: me)? (?:dizer |contar |falar |explicar )?/i, '')
    .trim();
  const t = fold(raw);
  if (last && (/\b(dele|dela|deles|delas|ele|ela|eles|elas)$/.test(t) || (/^e /.test(t) && t.length < 45))) {
    const f = FOLLOW.find(([re]) => re.test(t));
    if (f) return { topic: last.topic, facet: f[1] };
    const other = t.match(/^e (?:quem (?:e|sao) |sobre |quanto a )?(?:o |a |os |as )?(.{2,40})$/);
    if (other && /^e /.test(t)) return { topic: raw.slice(raw.length - other[1].length), facet: 'geral' };
  }
  for (const [re, facet] of LEADS) {
    const m = t.match(re);
    if (!m) continue;
    const topic = raw.slice(m[0].length).replace(/^["'“]|["'”]$/g, '').replace(/,? (na|da|nos|dos) (marvel|dc|quadrinhos|hqs?)$/i, '').trim();
    if (topic.length < 2 || topic.length > 70 || NOT_TOPIC.test(fold(topic)) || /^(ele|ela|eles|elas|isso|aquilo)$/.test(fold(topic))) return null;
    return { topic, facet };
  }
  return null;
}

/* ---------- Busca ---------- */

const words = (s: string) => fold(s).split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !/^(de|do|da|dos|das|os|as|the|of|and|em|no|na)$/.test(w));
const COMICS = /quadrinh|banda desenhada|\bhqs?\b|marvel|dc comics|super-?her|supervil|personagem|roteirista|desenhista|comic|graphic novel|manga/;
const SCREEN = /\((filme|film|serie|tv|jogo|video ?game|universo cinematografico|ucm)|universo cinematografico|cinematic universe|filme .{0,30}de \d{4}/;

const cache = new Map<string, Article | null>();

async function query(lang: 'pt' | 'en', params: Record<string, string>, signal?: AbortSignal) {
  const u = new URL(`https://${lang}.wikipedia.org/w/api.php`);
  for (const [k, v] of Object.entries({ action: 'query', format: 'json', formatversion: '2', origin: '*', redirects: '1', ...params })) u.searchParams.set(k, v);
  const r = await fetch(u, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(9000)]) : AbortSignal.timeout(9000), credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!r.ok) throw new Error(`Wikipédia respondeu ${r.status}`);
  return ((await r.json()).query?.pages ?? []) as { index?: number; title: string; extract?: string; fullurl?: string; pageprops?: object }[];
}

export async function lookup(topic: string, signal?: AbortSignal): Promise<Article | null> {
  const key = fold(topic);
  if (cache.has(key)) return cache.get(key)!;
  const want = words(topic);
  const open = async (lang: 'pt' | 'en', p: { title: string; extract?: string; fullurl?: string }) => {
    const [full] = await query(lang, { titles: p.title, prop: 'extracts', explaintext: '1', exsectionformat: 'wiki' }, signal);
    const a: Article = { title: p.title, url: p.fullurl ?? `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(p.title)}`, lang, intro: p.extract!, body: full?.extract ?? p.extract! };
    cache.set(key, a);
    return a;
  };
  // Primeiro o nome exato. Os redirecionamentos resolvem apelidos: Coringa leva a Joker (DC Comics).
  const name = topic.charAt(0).toUpperCase() + topic.slice(1);
  const exact = async (title: string) => {
    const [p] = await query('pt', { titles: title, prop: 'extracts|info|pageprops', exintro: '1', explaintext: '1', inprop: 'url', ppprop: 'disambiguation' }, signal);
    return p?.extract && !p.pageprops ? p : undefined;
  };
  const isComics = (p?: { title: string; extract?: string }) => !!p && COMICS.test(fold(`${p.title} ${p.extract!.slice(0, 420)}`)) && !SCREEN.test(fold(p.title));
  const [marvel, dc, plain] = await Promise.all([exact(`${name} (Marvel Comics)`), exact(`${name} (DC Comics)`), exact(name)]);
  const sure = isComics(plain) ? plain : [marvel, dc].find(isComics);
  if (sure) return open('pt', sure);
  for (const [lang, extra] of [['pt', ' quadrinhos'], ['pt', ''], ['en', ' comics']] as const) {
    const found = await query(lang, { generator: 'search', gsrnamespace: '0', gsrlimit: '6', gsrsearch: topic + extra, prop: 'extracts|info|pageprops', exintro: '1', explaintext: '1', exlimit: '6', inprop: 'url', ppprop: 'disambiguation' }, signal);
    const best = found
      .filter((p) => p.extract && !p.pageprops && !/^(lista|anexo|list) /i.test(p.title))
      .map((p) => {
        const title = words(p.title.replace(/\(.*?\)/g, ''));
        const hit = want.filter((w) => title.some((x) => x === w || (w.length > 4 && x.startsWith(w.slice(0, -1))))).length / Math.max(1, want.length);
        const head = fold(`${p.title} ${p.extract!.slice(0, 420)}`);
        const about = COMICS.test(head);
        return { p, hit, about, score: hit * 4 + (about ? 2 : 0) - (SCREEN.test(head) ? 1.6 : 0) - (title.length - want.length > 2 ? 0.8 : 0) - (p.index ?? 9) * 0.12 };
      })
      // Sem o nome no título, ou fora do mundo dos quadrinhos, é melhor não arriscar.
      .filter((x) => x.hit >= 0.6 && (x.about || extra === ''))
      .sort((a, b) => b.score - a.score)[0];
    if (!best || (!best.about && lang === 'pt' && extra === '' && want.length < 2)) continue;
    // "Pelé" não é "Jeremias: Pele": o nome exato vale mais que um título parecido.
    if (plain && words(best.p.title.replace(/\(.*?\)/g, '')).length > want.length) return open('pt', plain);
    return open(lang, best.p);
  }
  if (plain) return open('pt', plain);
  cache.set(key, null);
  return null;
}

/* ---------- Escolha do trecho ---------- */

const sentences = (s: string) => {
  const out: string[] = [];
  for (const p of s.replace(/\[\d+\]/g, '').replace(/\s*\([^()]*(?:em ingl[eê]s|no original|bra\/prt)[^()]*\)/gi, '').split(/\n+/)) {
    for (const x of p.split(/(?<=[.!?]["”)]?)\s+(?=["“(]?[A-ZÀ-Ý])/)) {
      const prev = out[out.length - 1];
      // "Dr. Stephen" e "J. J." não terminam frase.
      if (prev && /(?:\b(?:Dr|Dra|Sr|Sra|Prof|St|Jr|Mr|Mrs|vol|n|p|ed)|\b[A-Z])\.$/.test(prev)) out[out.length - 1] = `${prev} ${x}`;
      else if (x.trim()) out.push(x.trim());
    }
    if (out.length) out.push('');
  }
  return out.filter((x) => x.length > 30);
};
const HEAD: Record<Facet, RegExp> = {
  geral: /^$/,
  criador: /criacao|creation|conception|producao|publicacao|publication/,
  aparicao: /publicacao|criacao|publication|historico/,
  poderes: /poder|habilidade|powers|abilities|equipamento/,
  origem: /origem|biografia|historia|origin|biography/,
  inimigos: /inimig|vilo|vilao|enem|villain|rogues/,
  equipe: /membro|formac|integrante|equipe|members|roster/,
};
const SAYS: Record<Facet, RegExp> = {
  geral: /./,
  criador: /criad[oa]s? (por|pel)|criac|roteir|escrit|desenh|created by|written by/,
  aparicao: /primeira (aparic|vez|edic)|apareceu|estre(ou|ia|ando)|lancad|publicad|first appear|debut/,
  poderes: /poder|habilidade|forca|superforca|capaz|consegue|invulner|voar|telepat|strength|ability|power/,
  origem: /origem|nasc|filh[oa]|transform|tornou|ganhou|criad|born|origin/,
  inimigos: /inimig|vilo|vilao|rival|advers|enem|villain/,
  equipe: /membro|integr|fundador|equipe|formad|member|team/,
};
const SPOIL = /\b(morr\w*|mort[eo]s?|mata\w*|mat(ou|aram)|assassin\w*|ressuscit\w*|sacrific\w*|traiu|trai[cç]\w*|revela\w*|dies|killed|death)\b/;

export function excerpt(a: Article, facet: Facet, guard: boolean): { text: string; exact: boolean; cut: boolean } {
  let pool = sentences(a.intro);
  let exact = facet === 'geral';
  if (facet !== 'geral') {
    const parts = a.body.split(/\n*^={2,}\s*(.+?)\s*={2,}\s*$/m);
    const direct = sentences(a.intro).filter((s) => SAYS[facet].test(fold(s)));
    let section = '';
    for (let i = 1; i < parts.length; i += 2) if (HEAD[facet].test(fold(parts[i])) && parts[i + 1]?.trim().length > 60) { section = parts[i + 1]; break; }
    const inSection = sentences(section);
    const picked = [...(facet === 'criador' || facet === 'aparicao' ? direct : []), ...inSection.filter((s) => SAYS[facet].test(fold(s))), ...inSection, ...direct];
    if (picked.length) {
      pool = [...new Set(picked)];
      exact = true;
    } else {
      const any = sentences(a.body).filter((s) => SAYS[facet].test(fold(s)));
      exact = any.length > 0;
      if (any.length) pool = any;
    }
  }
  const safe = guard ? pool.filter((s) => !SPOIL.test(fold(s))) : pool;
  let text = '';
  for (const s of safe) {
    if (text && text.length + s.length > 620) break;
    text += `${text ? ' ' : ''}${s}`;
    if (text.length > 420) break;
  }
  return { text: text.slice(0, 900), exact, cut: safe.length < pool.length };
}

const NAMES: Record<Facet, string> = { geral: '', criador: 'quem criou', aparicao: 'a primeira aparição', poderes: 'os poderes', origem: 'a origem', inimigos: 'os inimigos', equipe: 'os membros' };

export const canSearch = () => settings.get().webKnowledge && navigator.onLine && !platform.artifact;

/** Uma saga que a pessoa ainda está lendo: o resumo dela entregaria o final. */
export function wouldSpoil(topic: string) {
  const w = words(topic).filter((x) => !/^\d+$/.test(x));
  if (!w.length) return undefined;
  return library.get().comics.find((c) => {
    if (statusOf(c) === 'concluida') return false;
    const s = words(parseSeries(c.title.replace(/^\d+\s+/, '')).series).filter((x) => !/^(v?\d+|hqbr)$/.test(x));
    return s.length > 0 && w.every((x) => s.includes(x)) && s.length === w.length;
  });
}

export async function answerFromWiki(q: { topic: string; facet: Facet }, signal: AbortSignal, brave = false): Promise<Reply | null> {
  // Autor e primeira aparição não entregam a história.
  const risky = !brave && (q.facet === 'geral' || q.facet === 'origem') && wouldSpoil(q.topic);
  if (risky)
    return {
      text: `**${risky.title}** está na sua biblioteca e você ainda não terminou. Um resumo dessa história pode entregar o final. Quer mesmo assim?`,
      actions: [{ label: 'Quero, com spoiler', command: `pesquisar com spoiler ${q.topic}` }],
    };
  const a = await lookup(q.topic, signal);
  if (!a) return null;
  last = { topic: q.topic };
  const open = findComic(reading.get().comicId);
  const e = excerpt(a, q.facet, !brave && !!open && statusOf(open) !== 'concluida');
  if (!e.text) return null;
  const lead = !e.exact ? `Não achei ${NAMES[q.facet]} no artigo, mas aqui vai o essencial.\n\n` : a.lang === 'en' ? 'Só encontrei em inglês:\n\n' : '';
  const more = (['poderes', 'origem', 'criador'] as Facet[]).filter((f) => f !== q.facet && HEAD[f].test(fold([...a.body.matchAll(/^={2,}\s*(.+?)\s*={2,}\s*$/gm)].map((m) => m[1]).join(' '))));
  return {
    text: `${lead}${e.text}${e.cut ? '\n\nDeixei de fora trechos que podiam ter spoiler.' : ''}`,
    links: [{ title: `Wikipédia${a.lang === 'en' ? ' em inglês' : ''}: ${a.title}`, url: a.url }],
    actions: more.slice(0, 3).map((f) => ({ label: { poderes: 'Poderes', origem: 'Origem', criador: 'Quem criou' }[f as 'poderes']!, command: { poderes: `quais os poderes de ${q.topic}`, origem: `qual a origem de ${q.topic}`, criador: `quem criou ${q.topic}` }[f as 'poderes']! })),
  };
}

/** O mesmo artigo, em forma de texto para a IA consultar. */
export async function researchFor(topic: string, signal: AbortSignal) {
  const a = await lookup(topic, signal);
  if (!a) return null;
  last = { topic };
  return { article: a, text: a.body.replace(/\n{2,}/g, '\n').slice(0, 3600) };
}
