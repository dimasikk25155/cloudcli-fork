/** Текст файла по ссылке просмотра — для текста и Markdown. */
import { useEffect, useState } from 'react';

/** Текст по ссылке просмотра; 403/404 у ссылки — сигнал перезапросить. */
export function useViewText(url: string, onViewFailed: () => void): { text: string | null; error: string | null } {
  const [state, setState] = useState<{ url: string; text: string | null; error: string | null }>({ url, text: null, error: null });
  useEffect(() => {
    let cancelled = false;
    setState({ url, text: null, error: null });
    fetch(url, { credentials: 'omit' })
      .then(async (response) => {
        if (cancelled) return;
        if (response.status === 403 || response.status === 404 || response.status === 410) {
          onViewFailed();
          return;
        }
        if (!response.ok) throw new Error(`сервер ответил ${response.status}`);
        const text = await response.text();
        if (!cancelled) setState({ url, text, error: null });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ url, text: null, error: error instanceof Error ? error.message : String(error) });
      });
    return () => {
      cancelled = true;
    };
    // onViewFailed меняется на каждый рендер вкладки; перечитываем только по новой ссылке.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);
  return state.url === url ? { text: state.text, error: state.error } : { text: null, error: null };
}
