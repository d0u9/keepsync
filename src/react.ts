import { useCallback, useSyncExternalStore } from "react";
import type { Copy, KeepSync, LinkState, Thing } from "./index.js";

// useCopy follows a thing while the component is mounted. Define the thing
// outside of the component, or memoize it.
export function useCopy<T>(sync: KeepSync, thing: Thing<T>): Copy<T> {
  const subscribe = useCallback(
    (listener: () => void) => sync.follow(thing, listener),
    [sync, thing],
  );
  const get = () => sync.copy(thing);
  return useSyncExternalStore(subscribe, get, get);
}

export function useLink(sync: KeepSync): LinkState {
  const { subscribe, getState } = sync.link;
  return useSyncExternalStore(subscribe, getState, getState);
}
