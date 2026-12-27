import { useSyncExternalStore } from 'react';

/** Estado global mínimo: um valor imutável, assinantes e um hook com seletor. */
export function createStore<T extends object>(initial: T) {
  let state = initial;
  const listeners = new Set<() => void>();
  const get = () => state;
  const set = (patch: Partial<T> | ((s: T) => Partial<T>)) => {
    state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
    listeners.forEach((l) => l());
  };
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  };
  const use = <S,>(select: (s: T) => S): S =>
    useSyncExternalStore(subscribe, () => select(state));
  return { get, set, subscribe, use };
}
