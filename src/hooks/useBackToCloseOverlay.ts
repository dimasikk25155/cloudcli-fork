import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import {
  decideOverlayHistoryAction,
  pushOverlayState,
  readOverlayStack,
  removeOverlayState,
  type OverlayHookPhase,
  type OverlayId,
} from './projectRouteState';

/**
 * Binds a full-screen overlay/sheet (Settings, mobile Projects drawer, mobile
 * Canvas, mobile Pulse, Tool panels) to browser history so hardware/swipe Back
 * closes the overlay instead of navigating away from the current view.
 */
export function useBackToCloseOverlay(id: OverlayId, isOpen: boolean, onClose: () => void): void {
  const location = useLocation();
  const navigate = useNavigate();
  const phaseRef = useRef<OverlayHookPhase>('idle');
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const overlayStack = readOverlayStack(location.state);
    const action = decideOverlayHistoryAction({
      id,
      isOpen,
      phase: phaseRef.current,
      overlayStack,
    });

    phaseRef.current = action.nextPhase;

    const currentUrl = `${location.pathname}${location.search}${location.hash}`;

    switch (action.kind) {
      case 'push':
        navigate(currentUrl, { state: pushOverlayState(location.state, id) });
        break;
      case 'close_ui':
        onCloseRef.current();
        break;
      case 'pop_history':
        navigate(-1);
        break;
      case 'strip_overlay':
        navigate(currentUrl, { state: removeOverlayState(location.state, id), replace: true });
        break;
      case 'none':
        break;
    }
  }, [id, isOpen, location.hash, location.pathname, location.search, location.state, navigate]);
}
