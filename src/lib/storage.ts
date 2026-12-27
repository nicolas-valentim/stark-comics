import { useEffect, useState } from 'react';
import { library } from './library';

export interface StorageInfo {
  usage: number;
  quota: number;
  persisted: boolean;
}

export async function storageInfo(): Promise<StorageInfo | null> {
  try {
    const [e, persisted] = await Promise.all([navigator.storage.estimate(), navigator.storage.persisted()]);
    return { usage: e.usage ?? 0, quota: e.quota ?? 0, persisted };
  } catch {
    return null;
  }
}

/** Pede ao navegador para não apagar os dados sozinho quando o aparelho ficar sem espaço. */
export async function requestPersistence() {
  try {
    return (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch {
    return false;
  }
}

export const isLow = (s: StorageInfo) => s.quota > 0 && (s.quota - s.usage < 300 * 1024 * 1024 || s.usage / s.quota > 0.9);

export function useStorageInfo() {
  const comics = library.use((s) => s.comics.length);
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    void storageInfo().then(setInfo);
  }, [comics, tick]);
  return [info, () => setTick((t) => t + 1)] as const;
}
