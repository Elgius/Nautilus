"use client";

import { useEffect } from 'react';

export function useDreamerPresence(userId: string) {
  useEffect(() => {
    const tabId = crypto.randomUUID();
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    let sequence = 0;
    let active = false;

    function signal(next: boolean) {
      active = next;
      void fetch('/api/dreamer/presence', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({ tabId, sequence: ++sequence, active, timeZone }),
      }).catch(() => {});
    }

    function sync() {
      if (document.visibilityState === 'visible') signal(true);
      else if (active) signal(false);
    }

    function leave() { if (active) signal(false); }

    sync();
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') signal(true);
    }, 25_000);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pageshow', sync);
    window.addEventListener('pagehide', leave);
    window.addEventListener('online', sync);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('pageshow', sync);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('online', sync);
      leave();
    };
  }, [userId]);
}
