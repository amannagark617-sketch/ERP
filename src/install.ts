import { useSyncExternalStore } from 'react';

/** Installing the app on a phone / computer (home-screen icon, opens without browser bars). */
let offer: (Event & { prompt: () => Promise<unknown> }) | null = null;
const subs = new Set<() => void>();
const tell = () => subs.forEach(f => f());
const installed = () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export function startPwa() {
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); offer = e as typeof offer; tell(); });
  window.addEventListener('appinstalled', () => { offer = null; tell(); });
  // A new version was published while the app was open: its old files are gone, so load the new one (once)
  window.addEventListener('vite:preloadError', () => { if (sessionStorage.getItem('reloaded') !== '1') { sessionStorage.setItem('reloaded', '1'); location.reload(); } });
  if (import.meta.env.PROD && 'serviceWorker' in navigator && window.top === window) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => { /* works without it */ }); });
  }
}

/** 'prompt' = one tap installs; 'ios' = Safari needs the Share menu; '' = installed already or not possible here. */
export const useInstall = (): '' | 'prompt' | 'ios' =>
  useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f); }; }, () => (installed() ? '' : offer ? 'prompt' : isIos ? 'ios' : ''));
export async function installNow() { const o = offer; offer = null; await o?.prompt(); tell(); }
