import { useState, useEffect, useRef } from 'react';

// Pull-to-refresh: how far (px, after resistance) to drag before releasing refreshes
export const PULL_THRESHOLD = 70;

export default function usePullToRefresh(onRefresh) {
  // Pull-to-refresh for phones: at the very top of the page, drag down past the
  // threshold and let go. Works in the installed (home screen) app too, where the
  // browser's own pull-to-refresh isn't available.
  const [pullDistance, setPullDistance] = useState(0);
  const pullRef = useRef({ startY: null, distance: 0 });
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;

  useEffect(() => {
    const onStart = (e) => {
      // only when already scrolled to the top, and with a single finger
      pullRef.current.startY = window.scrollY <= 0 && e.touches.length === 1 ? e.touches[0].clientY : null;
      pullRef.current.distance = 0;
    };
    const onMove = (e) => {
      if (pullRef.current.startY === null) return;
      const dy = e.touches[0].clientY - pullRef.current.startY;
      if (dy <= 0 || window.scrollY > 0) {
        pullRef.current.distance = 0;
        setPullDistance(0);
        return;
      }
      const distance = Math.min(dy * 0.5, 110); // resistance, like native pull-to-refresh
      pullRef.current.distance = distance;
      setPullDistance(distance);
      if (e.cancelable) e.preventDefault(); // stop the page from bouncing while pulling
    };
    const onEnd = () => {
      if (pullRef.current.startY === null) return;
      const pulledEnough = pullRef.current.distance >= PULL_THRESHOLD;
      pullRef.current = { startY: null, distance: 0 };
      setPullDistance(0);
      if (pulledEnough) refreshRef.current();
    };
    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd);
    window.addEventListener('touchcancel', onEnd);
    return () => {
      window.removeEventListener('touchstart', onStart);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onEnd);
      window.removeEventListener('touchcancel', onEnd);
    };
  }, []);

  return pullDistance;
}
