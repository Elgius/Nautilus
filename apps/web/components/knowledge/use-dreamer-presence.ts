"use client";

import { useEffect } from 'react';

export function useDreamerPresence(userId: string) {
  useEffect(() => {
    const tabId = crypto.randomUUID();
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    let sequence = 0;
    let active = false;

    let lastInput = Date.now();
    let sentAt = 0;
    function interact() {
      lastInput = Date.now();
      if (active && lastInput - sentAt >= 10_000) signal(true);
    }

    function signal(next: boolean, hidden = false) {
      active = next;
      sentAt = Date.now();
      void fetch('/api/dreamer/presence', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({ tabId, sequence: ++sequence, active, timeZone, hidden, idleMs: Math.max(0, Math.min(86_400_000, sentAt - lastInput)) }),
      }).catch(() => {});
    }

    function sync() {
      if (document.visibilityState === 'visible') { lastInput = Date.now(); signal(true); }
      else if (active) signal(false, true);
    }

    function leave() { signal(false); }

    const events = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'input'];
    for (const event of events) window.addEventListener(event, interact, { passive: true });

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
      for (const event of events) window.removeEventListener(event, interact);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('pageshow', sync);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('online', sync);
      leave();
    };
  }, [userId]);
}
