// New-version check for pages left open (e.g. the installed phone app) across a deploy.
import { useState, useEffect, useCallback } from 'react';
import { BASE } from '../lib/env';

export default function useUpdateCheck() {
  // New-version check: an open page (especially the installed phone app, which is
  // rarely closed) keeps running the old code after a deploy. Compare the script this
  // page loaded with the one in the latest index.html.
  const [updateReady, setUpdateReady] = useState(false);
  const checkForUpdate = useCallback(async () => {
    if (!import.meta.env.PROD) return false;
    try {
      const current = document.querySelector('script[type="module"][src*="/assets/"]')?.getAttribute('src');
      if (!current) return false;
      // Fetch the app root (/uptime/), not /uptime/index.html (the assets layer redirects index.html paths).
      const res = await fetch(`${BASE}/`, { cache: 'no-store' });
      if (!res.ok) return false;
      const latest = (await res.text()).match(/<script[^>]+src="([^"]*\/assets\/[^"]+\.js)"/)?.[1];
      const isNew = Boolean(latest && latest !== current);
      if (isNew) setUpdateReady(true);
      return isNew;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    checkForUpdate();
    const timer = setInterval(checkForUpdate, 2 * 60 * 1000);
    // Coming back to the app (e.g. reopening it from the phone's app switcher):
    // if a new version is out, load it straight away - nobody is mid-task.
    const onVisible = async () => {
      if (document.visibilityState === 'visible' && (await checkForUpdate())) window.location.reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [checkForUpdate]);

  return { updateReady, checkForUpdate };
}
