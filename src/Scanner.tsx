import { Camera } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useStore } from './store';
import { resolveScan } from './scan';
import { findItems } from './ui';
import { num } from './utils';
import { stockOnHand } from './domain';

export type ScanResult = { ok: boolean; text: string };
/** With the camera a code counts again only after it has been out of view this long, so one piece is never counted twice. */
const GAP_MS = 1500;

function beep(ok: boolean) {
  try {
    const C = window.AudioContext || (window as any).webkitAudioContext;
    const ctx = ((beep as any).ctx ??= new C()) as AudioContext;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = ok ? 1200 : 260; g.gain.value = 0.12;
    o.connect(g).connect(ctx.destination); o.start(); o.stop(ctx.currentTime + (ok ? 0.09 : 0.35));
    navigator.vibrate?.(ok ? 60 : [120, 60, 120]);
  } catch { /* sound is a nicety */ }
}

/**
 * One scan box for every screen. Works with
 *  - a USB / Bluetooth barcode scanner (it types the code and presses Enter),
 *  - the phone or laptop camera,
 *  - typing the code by hand.
 */
export default function Scanner({ onCode, hint, compact, onPick, inStock }: {
  onCode: (code: string) => ScanResult; hint?: string; compact?: boolean;
  /** also find items by name in the same box */ onPick?: (itemId: string) => void; inStock?: boolean;
}) {
  const s = useStore();
  const [open, setOpen] = useState(false), [hi, setHi] = useState(0);
  const [text, setText] = useState('');
  const [cam, setCam] = useState(false);
  const [error, setError] = useState('');
  const [last, setLast] = useState<ScanResult>();
  const input = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const handler = useRef(onCode);
  handler.current = onCode;

  const take = (code: string) => { const r = handler.current(code); beep(r.ok); setLast(r); };

  // On a computer the box is ready for the USB scanner at once; on a phone that would only pop up the keyboard
  useEffect(() => { if (!compact && window.matchMedia?.('(pointer: fine)').matches) input.current?.focus({ preventScroll: true }); }, [compact]);

  useEffect(() => {
    if (!cam) return;
    let stopped = false;
    let controls: { stop: () => void } | undefined;
    const seen = new Map<string, number>();
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser does not allow the camera here. Open the app on its own https:// address.');
        const { BrowserMultiFormatReader } = await import('@zxing/browser'); // loaded only when the camera is used
        if (stopped) return;
        const reader = new BrowserMultiFormatReader(undefined, { delayBetweenScanAttempts: 120, delayBetweenScanSuccess: 200 });
        const c = await reader.decodeFromConstraints({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } } }, video.current!, res => {
          if (!res || stopped) return;
          const code = res.getText(), now = Date.now(), prev = seen.get(code) ?? 0;
          seen.set(code, now);
          if (now - prev > GAP_MS) take(code);
        });
        if (stopped) c.stop(); else controls = c;
      } catch (e) {
        if (stopped) return;
        const n = (e as Error).name;
        setError(n === 'NotAllowedError' ? 'Camera permission was refused. Allow the camera for this site in the browser settings, then try again.'
          : n === 'NotFoundError' ? 'No camera was found on this device.' : 'Camera could not start: ' + (e as Error).message);
        setCam(false);
      }
    })();
    return () => { stopped = true; controls?.stop(); };
  }, [cam]);

  const list = onPick && open && text.trim() && !resolveScan(s, text).length ? findItems(s, text, inStock) : [];
  const pick = (i: number) => { onPick!(list[i].id); setText(''); setLast(undefined); setOpen(false); };
  const label = onPick ? 'Type a name, or scan' : 'Scan or type a code';
  return (
    <div className="scanner">
      <div className="row">
        <div className="pick scan-pick">
          <input ref={input} className="scan-input" value={text} placeholder={label} aria-label={label} autoComplete="off" onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
            onChange={e => { setText(e.target.value); setOpen(true); setHi(0); }}
            onKeyDown={e => {
              if (e.key === 'ArrowDown' && list.length) { e.preventDefault(); setHi(Math.min(hi + 1, list.length - 1)); } else if (e.key === 'ArrowUp' && list.length) { e.preventDefault(); setHi(Math.max(hi - 1, 0)); }
              else if (e.key === 'Enter') { e.preventDefault(); if (list[hi]) { pick(hi); return; } const t = text.trim(); setText(''); if (t) take(t); }
            }} />
          {list.length > 0 && <ul role="listbox">{list.map((i, k) => (
            <li key={i.id} role="option" aria-selected={k === hi} className={k === hi ? 'hi' : ''} onMouseEnter={() => setHi(k)} onMouseDown={e => { e.preventDefault(); pick(k); }}>
              <span>{i.name}<small>{[i.code, i.category].filter(Boolean).join(' · ')}</small></span><span className="nw">{num(stockOnHand(s, i.id))} {i.unit}</span></li>
          ))}</ul>}
        </div>
        <button type="button" className={'btn' + (cam ? '' : ' primary')} onClick={() => { setError(''); setCam(!cam); }}>{cam ? 'Stop camera' : <><Camera size={19} />Camera</>}</button>
      </div>
      {cam && <video ref={video} className="scan-video" muted playsInline />}
      {error && <p className="bad" role="alert">{error}</p>}
      {last ? <p className={'scan-last ' + (last.ok ? 'ok' : 'bad')} role="status">{last.ok ? '✓ ' : '✗ '}{last.text}</p> : hint && <p className="mut scan-last">{hint}</p>}
    </div>
  );
}
