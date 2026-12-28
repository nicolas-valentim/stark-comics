import type { InsightKind } from './insights.js';
import type { ComicMeta } from './stats.js';

/** Contrato entre o app e o backend do J.A.R.V.I.S. Usado pelos dois lados. */

export interface ReadingContext {
  title: string;
  /** Página atual, começando em 1. É também o limite antispoiler. */
  page: number;
  totalPages: number;
  /** Páginas já lidas até a atual, em intervalos: "1-12, 15". */
  readPages: string;
  /** Anotações sobre páginas já lidas, feitas a partir das imagens com autorização. */
  notes: { page: number; text: string }[];
}

export interface JarvisContext {
  userName?: string;
  reading?: ReadingContext;
  /** Resumo da biblioteca; ausente quando o usuário desativa o compartilhamento. */
  /** Estatísticas de leitura da própria pessoa, já calculadas pelo app. */
  stats?: string;
  /** O que a pessoa pediu para lembrar, em conversas anteriores. */
  memory?: string[];
  /** Data e hora locais. */
  now?: string;
  /** O app consegue pesquisar na Wikipédia a pedido da IA. */
  canSearch?: boolean;
  /** Tratamento preferido: senhor, senhora ou o nome. */
  address?: string;
  library?: { title: string; status: string; page: number; totalPages: number; favorite: boolean }[];
}

export interface PageImage {
  page: number;
  mediaType: 'image/jpeg';
  /** Base64, sem o prefixo data:. */
  data: string;
}

export interface Turn {
  role: 'user' | 'assistant';
  text: string;
}

export type JarvisRequest =
  | { kind: 'chat'; turns: Turn[]; context: JarvisContext; images?: PageImage[] }
  | { kind: 'analyze'; title: string; previous: string; images: PageImage[] }
  | { kind: 'insights'; request: InsightRequest; images?: PageImage[] };

export interface InsightRequest {
  topic: InsightKind;
  title: string;
  meta?: ComicMeta;
  /** Página atual, começando em 1: limite antispoiler. */
  page: number;
  totalPages: number;
  notes: { page: number; text: string }[];
  /** Títulos já mostrados, para não repetir. */
  avoid: string[];
}

export interface WebSource {
  title: string;
  url: string;
}

export interface JarvisStatus {
  configured: boolean;
  provider?: string;
  model?: string;
  /** Aviso de privacidade do provedor, mostrado antes de enviar páginas. */
  note?: string;
  needsCode: boolean;
  codeOk: boolean;
  /** O provedor só permite maiores de 18: o app pede a confirmação antes do primeiro uso. */
  adultsOnly?: boolean;
}

export type JarvisErrorCode =
  | 'nao-configurado'
  | 'codigo'
  | 'limite'
  | 'grande'
  | 'invalido'
  | 'provedor'
  | 'credencial'
  | 'tempo';

export type JarvisResponse = { text: string; sources?: WebSource[] } | { error: JarvisErrorCode; message: string; retryAfter?: number };

export const LIMITS = {
  turns: 24,
  turnChars: 6000,
  images: 4,
  imageBase64: 1_400_000,
  notes: 400,
  noteChars: 900,
  library: 400,
};
