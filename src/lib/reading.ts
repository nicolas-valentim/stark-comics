import type { ReaderApi } from '../reader/PagedView';
import { createStore } from './store';

/** O que está aberto no leitor agora. O J.A.R.V.I.S. lê e controla o leitor por aqui. */
export const reading = createStore<{ comicId?: string; pages: number[]; api?: ReaderApi }>({ pages: [] });

/** Última página à mostra, começando em 0: é o limite antispoiler. */
export const currentPage = () => Math.max(0, ...reading.get().pages);
