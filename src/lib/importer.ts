import ImportWorker from './importer.worker?worker';
import type { ImportErrorCode, ImportRequest, WorkerReply } from './importer.worker';
import type { Comic } from './db';
import { addComic, uid } from './library';
import { account, importOwner } from '../cloud/account';
import { syncSoon } from '../cloud/sync';
import { requestPersistence } from './storage';
import { createStore } from './store';
import { ui } from './ui-store';

export interface Job {
  id: string;
  name: string;
  file: File;
  state: 'fila' | 'ativo' | 'pronto' | 'erro';
  phase?: string;
  fraction: number;
  comic?: Comic;
  code?: ImportErrorCode;
  message?: string;
  warning?: string;
  allowDuplicate?: boolean;
}

export const jobs = createStore<{ list: Job[] }>({ list: [] });

export const MESSAGES: Record<ImportErrorCode, string> = {
  vazio: 'O arquivo está vazio. Se ele está na nuvem, baixe para o aparelho antes de importar.',
  incompativel: 'Este arquivo não é um CBR, CBZ ou ZIP válido.',
  '7z': 'Este arquivo é um 7-Zip (CB7). Converta para CBZ e tente de novo.',
  pdf: 'Este arquivo é um PDF. O leitor aceita CBR, CBZ e ZIP com imagens.',
  senha: 'O arquivo está protegido por senha. Remova a senha e importe de novo.',
  corrompido: 'O arquivo está danificado e nenhuma página pôde ser recuperada. Baixe-o novamente.',
  'sem-imagens': 'Não há imagens dentro deste arquivo.',
  volume: 'Este RAR é dividido em várias partes. Junte as partes em um único arquivo.',
  espaco: 'Não há espaço suficiente. Exclua quadrinhos já lidos ou libere espaço no aparelho.',
  memoria: 'O arquivo é grande demais para a memória do navegador. Converta para CBZ, que é lido aos poucos.',
  duplicado: 'Este quadrinho já está na biblioteca.',
  desconhecido: 'Algo deu errado ao processar o arquivo.',
};

const PHASES = { lendo: 'Lendo o arquivo', extraindo: 'Extraindo páginas', capa: 'Preparando a capa' };

const patch = (id: string, p: Partial<Job>) =>
  jobs.set((s) => ({ list: s.list.map((j) => (j.id === id ? { ...j, ...p } : j)) }));

let running = false;

export function importFiles(files: Iterable<File>) {
  const list = [...files].map<Job>((file) => ({ id: uid(), name: file.name, file, state: 'fila', fraction: 0 }));
  if (!list.length) return;
  jobs.set((s) => ({ list: [...s.list.filter((j) => j.state !== 'pronto'), ...list] }));
  ui.set({ importOpen: true });
  void requestPersistence();
  void pump();
}

export function retryDuplicate(id: string) {
  patch(id, { state: 'fila', allowDuplicate: true, message: undefined, code: undefined });
  void pump();
}

export const dismissJob = (id: string) => jobs.set((s) => ({ list: s.list.filter((j) => j.id !== id) }));
export const clearFinished = () =>
  jobs.set((s) => ({ list: s.list.filter((j) => j.state === 'fila' || j.state === 'ativo') }));

async function pump() {
  if (running) return;
  running = true;
  for (let job; (job = jobs.get().list.find((j) => j.state === 'fila')); ) await runJob(job);
  running = false;
}

function runJob(job: Job) {
  patch(job.id, { state: 'ativo', phase: PHASES.lendo, fraction: 0 });
  // Um worker por arquivo: ao terminar, a memória do WebAssembly é devolvida ao aparelho.
  const worker = new ImportWorker();
  return new Promise<void>((resolve) => {
    const finish = (p: Partial<Job>) => {
      worker.terminate();
      patch(job.id, p);
      resolve();
    };
    worker.onmessage = (e: MessageEvent<WorkerReply>) => {
      const m = e.data;
      if (m.type === 'progress') patch(job.id, { phase: PHASES[m.phase], fraction: m.total ? m.done / m.total : 0 });
      else if (m.type === 'done') {
        addComic(m.comic);
        syncSoon();
        finish({
          state: 'pronto',
          fraction: 1,
          comic: m.comic,
          warning: m.damaged
            ? `Arquivo com defeito: ${m.skipped === 1 ? '1 página não pôde ser lida' : `${m.skipped} páginas não puderam ser lidas`}.`
            : undefined,
        });
      } else {
        console.warn('Importação falhou:', m.code, m.detail);
        finish({ state: 'erro', code: m.code, message: MESSAGES[m.code] });
      }
    };
    worker.onerror = (e) => {
      e.preventDefault();
      finish({ state: 'erro', code: 'desconhecido', message: MESSAGES.desconhecido });
    };
    const request: ImportRequest = {
      file: job.file,
      allowDuplicate: !!job.allowDuplicate,
      owner: importOwner(),
      viewer: account.get().me?.id,
    };
    worker.postMessage(request);
  });
}

/**
 * O Android não associa .cbr/.cbz a um tipo MIME, e o seletor deixaria esses arquivos
 * desabilitados. Lá o filtro é omitido e a verificação é feita pelo conteúdo.
 */
export function pickFiles() {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  if (!/Android|iPad|iPhone/i.test(navigator.userAgent)) input.accept = '.cbr,.cbz,.zip,.rar';
  input.style.display = 'none';
  input.onchange = () => {
    if (input.files) importFiles(input.files);
    input.remove();
  };
  input.oncancel = () => input.remove();
  document.body.append(input);
  input.click();
}

/** Recolhe arquivos que chegaram pelo menu Compartilhar do Android. */
export async function collectShared() {
  if (!('caches' in window)) return;
  try {
    const cache = await caches.open('stark-share');
    const files: File[] = [];
    for (const req of await cache.keys()) {
      const res = await cache.match(req);
      if (res) files.push(new File([await res.blob()], decodeURIComponent(res.headers.get('x-name') ?? 'quadrinho')));
      await cache.delete(req);
    }
    importFiles(files);
  } catch {
    /* sem Cache API neste contexto */
  }
}
