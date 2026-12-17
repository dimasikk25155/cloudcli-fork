import { useCallback, useEffect, useState } from 'react';

import {
  SIDEBAR_FONT_SCALE_DEFAULT,
  SIDEBAR_FONT_SCALE_EVENT,
  SIDEBAR_FONT_SCALE_STORAGE_KEY,
  readSidebarFontScale,
  writeSidebarFontScale,
} from '../utils/sidebarFontScale';

export function useSidebarFontScale() {
  const [fontScale, setFontScaleState] = useState<number>(readSidebarFontScale);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }

    const onCustomEvent = (event: Event) => {
      const detail = (event as CustomEvent<number>).detail;
      if (typeof detail === 'number') {
        setFontScaleState(detail);
      } else {
        setFontScaleState(readSidebarFontScale());
      }
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key === SIDEBAR_FONT_SCALE_STORAGE_KEY) {
        setFontScaleState(readSidebarFontScale());
      }
    };

    window.addEventListener(SIDEBAR_FONT_SCALE_EVENT, onCustomEvent);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(SIDEBAR_FONT_SCALE_EVENT, onCustomEvent);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setFontScale = useCallback((value: number) => {
    const next = writeSidebarFontScale(value);
    setFontScaleState(next);
  }, []);

  const resetFontScale = useCallback(() => {
    const next = writeSidebarFontScale(SIDEBAR_FONT_SCALE_DEFAULT);
    setFontScaleState(next);
  }, []);

  return { fontScale, setFontScale, resetFontScale };
}
