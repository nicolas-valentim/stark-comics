/** STARK INSIGHTS: contrato entre o app, o servidor e a IA. */
export const INSIGHT_KINDS = ['hq', 'personagens', 'bastidores', 'referencias', 'universo', 'sabia', 'pagina'] as const;
export type InsightKind = (typeof INSIGHT_KINDS)[number];

export interface Insight {
  title: string;
  text: string;
  /** "fonte": apoiado em uma página da web. "conhecimento": memória do modelo. "pagina": visto na imagem. "arquivo": ficha da HQ. */
  basis: 'fonte' | 'conhecimento' | 'pagina' | 'arquivo';
  sources?: { title: string; url: string }[];
  /** Página da HQ a que a curiosidade se refere, começando em 1. */
  page?: number;
}
