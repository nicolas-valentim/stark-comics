/** Contrato entre o app e a API de contas, nuvem e amigos. */
import type { AchievementState } from './achievements.js';
import type { ComicMeta, Lifetime, ReaderTitle, StatSession } from './stats.js';

/** Tamanho das partes de envio e download. O S3 exige no mínimo 5 MiB. */
export const PART = 8 * 1024 * 1024;

export interface Privacy {
  /** Quem vê o perfil além do cartão básico (nome, @ e avatar). */
  profile: 'ninguem' | 'amigos';
  /** Pode ser encontrado pelo @username exato. */
  searchable: boolean;
  stats: boolean;
  achievements: boolean;
  /** Atividades no feed dos amigos. */
  finished: boolean;
  milestones: boolean;
  /** Mostrar o nome das HQs nas atividades e retrospectivas. */
  titles: boolean;
}

export const DEFAULT_PRIVACY: Privacy = {
  profile: 'ninguem',
  searchable: true,
  stats: false,
  achievements: false,
  finished: false,
  milestones: false,
  titles: false,
};

export interface UserCard {
  username: string;
  displayName: string;
  avatar: string;
}

export interface Me extends UserCard {
  id: string;
  email: string;
  bio: string;
  createdAt: number;
  privacy: Privacy;
  usage: { used: number; quota: number; maxFile: number };
  unread: number;
}

export interface ServerConfig {
  accounts: boolean;
  email: boolean;
  signupCode: boolean;
  quota: number;
  maxFile: number;
}

/** Registro de uma HQ como viaja entre aparelhos. */
export interface CloudComic {
  id: string;
  fingerprint: string;
  title: string;
  titleAt: number;
  fileName: string;
  format: 'cbz' | 'cbr' | 'zip';
  pageCount: number;
  dims: { w: number; h: number }[];
  sizeBytes: number;
  importedAt: number;
  favorite: boolean;
  favoriteAt: number;
  /** Momento do último reinício: um valor maior descarta o progresso anterior. */
  epoch: number;
  lastReadAt?: number;
  lastPage: number;
  readPages: number[];
  finishedAt?: number;
  meta?: ComicMeta;
  metaAt: number;
  deleted?: boolean;
  /** Preenchidos pelo servidor. */
  file?: { hash: string; bytes: number; format: 'cbz' | 'cbr' | 'zip' };
  hasCover?: boolean;
}

export type CloudSession = StatSession & { fromPage: number; toPage: number };

export interface SyncRequest {
  since: number;
  tz: string;
  comics: CloudComic[];
  sessions: CloudSession[];
  settings?: Record<string, unknown>;
  settingsAt?: number;
  /** Apaga da conta as sessões terminadas até este momento. */
  clearHistoryAt?: number;
}

export interface SyncResponse {
  rev: number;
  comics: CloudComic[];
  sessions: CloudSession[];
  settings?: Record<string, unknown>;
  settingsAt: number;
  historyClearedAt: number;
  usage: Me['usage'];
  unread: number;
}

/** Combina duas versões da mesma HQ sem perder progresso de nenhuma. */
export function mergeComic(a: CloudComic, b: CloudComic): CloudComic {
  const newest = (x: number | undefined, y: number | undefined) => (y ?? 0) > (x ?? 0);
  const p = a.epoch !== b.epoch ? (a.epoch > b.epoch ? a : b) : null;
  const latest = newest(a.lastReadAt, b.lastReadAt) ? b : a;
  const ends = [a.finishedAt, b.finishedAt].filter((x): x is number => !!x);
  const name = newest(a.titleAt, b.titleAt) ? b : a;
  const fav = newest(a.favoriteAt, b.favoriteAt) ? b : a;
  const meta = newest(a.metaAt, b.metaAt) ? b : a;
  return {
    ...a,
    title: name.title,
    titleAt: name.titleAt,
    favorite: fav.favorite,
    favoriteAt: fav.favoriteAt,
    meta: meta.meta,
    metaAt: meta.metaAt,
    importedAt: Math.min(a.importedAt, b.importedAt),
    epoch: Math.max(a.epoch, b.epoch),
    lastReadAt: p ? p.lastReadAt : latest.lastReadAt,
    lastPage: p ? p.lastPage : latest.lastPage,
    readPages: p ? p.readPages : [...new Set([...a.readPages, ...b.readPages])].sort((x, y) => x - y),
    finishedAt: p ? p.finishedAt : ends.length ? Math.min(...ends) : undefined,
    deleted: a.deleted || b.deleted,
  };
}

/* ---------- Social ---------- */

export type Relation = 'eu' | 'nenhuma' | 'enviada' | 'recebida' | 'amigos';

export interface RecapField {
  id: 'tempo' | 'paginas' | 'sessoes' | 'explorados' | 'concluidos' | 'titulo' | 'dia' | 'sequencia' | 'estilo';
  label: string;
}
export const RECAP_FIELDS: RecapField[] = [
  { id: 'tempo', label: 'Tempo de leitura' },
  { id: 'paginas', label: 'Páginas lidas' },
  { id: 'sessoes', label: 'Sessões' },
  { id: 'explorados', label: 'Quadrinhos explorados' },
  { id: 'concluidos', label: 'Quadrinhos concluídos' },
  { id: 'dia', label: 'Dia favorito' },
  { id: 'sequencia', label: 'Dias seguidos' },
  { id: 'estilo', label: 'Estilo de leitor' },
  { id: 'titulo', label: 'Quadrinho mais lido' },
];

export interface PublishedRecap {
  week: string;
  publishedAt: number;
  values: { id: RecapField['id']; label: string; value: string }[];
}

export interface Profile extends UserCard {
  relation: Relation;
  /** Só o cartão básico está disponível. */
  limited: boolean;
  bio?: string;
  createdAt?: number;
  stats?: Lifetime;
  titles?: ReaderTitle[];
  achievements?: AchievementState[];
  recaps?: PublishedRecap[];
}

export interface FriendsList {
  friends: (UserCard & { since: number })[];
  incoming: (UserCard & { at: number })[];
  outgoing: (UserCard & { at: number })[];
}

export type ActivityKind = 'concluiu' | 'conquista' | 'recap' | 'marca';
export const REACTIONS = ['curtir', 'uau', 'fogo', 'rir'] as const;
export type Reaction = (typeof REACTIONS)[number];

export interface Activity {
  id: string;
  kind: ActivityKind;
  at: number;
  user: UserCard;
  mine: boolean;
  /** Título da HQ, só se o autor permite; conquista, marca ou retrospectiva. */
  title?: string;
  achievement?: string;
  pages?: number;
  recap?: PublishedRecap;
  reactions: Partial<Record<Reaction, number>>;
  myReaction?: Reaction;
}

export type NotificationKind = 'pedido' | 'aceito' | 'amigo' | 'marco' | 'reacao';
export interface Notification {
  id: string;
  kind: NotificationKind;
  at: number;
  read: boolean;
  actor?: UserCard;
  achievement?: string;
  pages?: number;
}

export const REPORT_REASONS = ['Perfil falso', 'Conteúdo ofensivo', 'Assédio', 'Spam', 'Outro'];

/** Marcas de páginas que viram atividade. */
export const PAGE_MARKS = [500, 1000, 2500, 5000, 10_000, 25_000, 50_000, 100_000];

export const USERNAME = /^[a-z0-9](?:[a-z0-9_.]{1,18})[a-z0-9]$/;
export const usernameHint = 'De 3 a 20 letras minúsculas, números, ponto ou sublinhado.';
