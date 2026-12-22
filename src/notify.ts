// notify calls every listener. What one throws is the application's error: it
// is reported as uncaught, and stops neither the others nor the library.
export function notify(listeners: Iterable<() => void>): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  }
}
