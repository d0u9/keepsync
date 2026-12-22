// PageEvents is what the state of the page means to the library.
export interface PageEvents {
  hidden(hidden: boolean): void; // hidden for long enough, or shown again
  suspend(): void; // the browser freezes the page
  wake(): void; // the page may have missed something
}

// watchPage reports page state, never judging by the user agent. It returns a
// function that stops it.
export function watchPage(on: PageEvents, hiddenDisconnectMs: () => number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onVisibility = () => {
    clearTimeout(timer);
    if (document.visibilityState === "visible") {
      on.hidden(false);
      on.wake();
    } else {
      timer = setTimeout(() => on.hidden(true), hiddenDisconnectMs());
    }
  };
  const onFreeze = () => on.suspend();
  const onWake = () => on.wake();
  const onPageShow = (e: PageTransitionEvent) => {
    if (e.persisted) on.wake();
  };

  // A page may open in a background tab.
  if (document.visibilityState !== "visible") onVisibility();
  document.addEventListener("visibilitychange", onVisibility);
  document.addEventListener("freeze", onFreeze);
  document.addEventListener("resume", onWake);
  window.addEventListener("online", onWake);
  window.addEventListener("pageshow", onPageShow);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibility);
    document.removeEventListener("freeze", onFreeze);
    document.removeEventListener("resume", onWake);
    window.removeEventListener("online", onWake);
    window.removeEventListener("pageshow", onPageShow);
  };
}
