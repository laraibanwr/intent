import { useEffect, useRef, type RefObject } from 'react';

/**
 * Restores initial scroll offset once content is ready and saves scroll position
 * on debounced scroll events as well as pagehide / visibilitychange.
 */
export function usePersistedScroll(
  scrollRef: RefObject<HTMLDivElement | null>,
  initialScrollTop: number,
  ready: boolean,
  restoreKey: string,
  onSaveScrollTop: (scrollTop: number) => void,
): void {
  const restoredKeyRef = useRef<string | null>(null);
  const saveRef = useRef(onSaveScrollTop);

  useEffect(() => {
    saveRef.current = onSaveScrollTop;
  }, [onSaveScrollTop]);

  useEffect(() => {
    if (!ready || restoredKeyRef.current === restoreKey) {
      return;
    }
    restoredKeyRef.current = restoreKey;
    if (initialScrollTop <= 0) {
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el) {
        el.scrollTop = initialScrollTop;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [ready, restoreKey, initialScrollTop, scrollRef]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }

    let timer: number | null = null;
    const flush = (): void => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      saveRef.current(Math.max(0, Math.round(el.scrollTop)));
    };

    const onScroll = (): void => {
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      timer = window.setTimeout(flush, 150);
    };

    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') {
        flush();
      }
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', flush);

    return () => {
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      el.removeEventListener('scroll', onScroll);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', flush);
    };
  }, [scrollRef, restoreKey]);
}
