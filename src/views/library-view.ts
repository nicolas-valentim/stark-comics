import type { SortKey } from '../lib/library';
import { createStore } from '../lib/store';

export type Filter = 'todas' | 'lendo' | 'novas' | 'concluidas' | 'favoritas';

/** Estado da tela Biblioteca, fora do componente para o J.A.R.V.I.S. poder mudá-lo. */
export const libraryView = createStore<{ query: string; sort: SortKey; filter: Filter }>({
  query: '',
  sort: 'recentes',
  filter: 'todas',
});
