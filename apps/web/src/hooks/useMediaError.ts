import { type SyntheticEvent, useCallback, useState } from 'react';

/**
 * Hook: returns { failed, onError } for use on <img> / <video> elements.
 * When the element fires an error event, `failed` flips to true so the
 * caller can swap in a <MediaPlaceholder>.
 */
export function useMediaError() {
  const [failed, setFailed] = useState(false);
  const onError = useCallback((e: SyntheticEvent<HTMLImageElement | HTMLVideoElement>) => {
    e.currentTarget.style.display = 'none';
    setFailed(true);
  }, []);
  return { failed, onError } as const;
}
