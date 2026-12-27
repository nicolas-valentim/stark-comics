/**
 * Diferenças entre rodar no próprio servidor (PWA completo) e dentro de uma página
 * publicada no Claude, onde não há service worker, instalação nem backend próprio.
 */
interface ClaudeHost {
  use(name: string): Promise<unknown>;
}

interface Downloads {
  save(f: { filename: string; data: Blob }): Promise<unknown>;
}

const host = (window as { claude?: ClaudeHost }).claude;

export const platform = {
  artifact: typeof host?.use === 'function',
  capability: async <T,>(name: string): Promise<T | null> => {
    try {
      return ((await host?.use(name)) as T) ?? null;
    } catch {
      return null;
    }
  },
  async saveFile(name: string, data: Blob): Promise<'salvo' | 'cancelado'> {
    if (platform.artifact) {
      const dl = await platform.capability<Downloads>('downloads');
      if (!dl) throw new Error('Esta página não permite baixar arquivos.');
      try {
        await dl.save({ filename: name, data });
        return 'salvo';
      } catch {
        return 'cancelado';
      }
    }
    const url = URL.createObjectURL(data);
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return 'salvo';
  },
};
