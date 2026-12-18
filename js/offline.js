// Eurotour · Service Worker registration, A2HS prompt & lazy offline tile pre-cache

import { S, lsGet, lsSet, showToast } from './state.js';
import { rtSegs, daySegs } from './geo.js';
import { D } from './data.js';

const SWOK =
  'serviceWorker' in navigator &&
  location.protocol === 'https:' &&
  window.top === window;

const TKEY = (st, z, x, y) => `https://t.local/${st}/${z}/${x}/${y}`;
const STATIC_ESTIMATE_MB = 43;

let LIST = null;
let RUN = false;
let done = 0;
let bytes = 0;
let fail = 0;
let _offRunSeq = 0;
let _offInited = false;

function offMeta() {
  const t = S.TRIP;
  return {
    id: (t && t.id) || 'eurotour',
    key: (t && t.offKey) || 'eurotour_off_v3',
    fallback: t ? t.offFallback : 'alps_off_v3',
    estMb: (t && t.offEstMb) || STATIC_ESTIMATE_MB
  };
}

export function resetOfflineForTrip() {
  RUN = false;
  ++_offRunSeq;
  LIST = null;
  done = 0;
  bytes = 0;
  fail = 0;
  updOff();
}

const isNativeApp = () => !!window.EurotourApp || /EurotourApp/.test(navigator.userAgent);

const mb = b =>
  b >= 1048576
    ? (b / 1048576).toFixed(b >= 1e8 ? 0 : 1).replace('.', ',') + ' МБ'
    : Math.max(1, Math.round(b / 1024)) + ' КБ';

// Computed lazily ONLY when user taps the offline download button
function tileList() {
  if (LIST) return LIST;
  const set = new Set();
  const add = (z, x, y) => set.add(z + '/' + x + '/' + y);
  const tx = (lo, z) => Math.floor(((lo + 180) / 360) * 2 ** z);
  const ty = (la, z) => {
    const s = Math.sin((la * Math.PI) / 180);
    return Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** z);
  };
  const box = (la, lo, km, z) => {
    const dl = km / 111;
    const dn = km / (111 * Math.cos((la * Math.PI) / 180));
    for (let x = tx(lo - dn, z); x <= tx(lo + dn, z); x++) {
      for (let y = ty(la + dl, z); y <= ty(la - dl, z); y++) add(z, x, y);
    }
  };

  const lines = [
    ...D.B.flatMap(b => rtSegs(b.route).map(sg => sg.p)),
    ...Object.values(D.DAYR || {}).flatMap(r => daySegs(r).map(sg => sg.p)),
    ...(D.WALK || []).map(w => w.c),
    ...(D.LIFT || []).map(lf => lf.c)
  ].filter(l => l && l.length);

  const pts = [
    ...D.B.map(b => b.ll),
    ...D.B.flatMap(b => b.all.map(s => [s[1], s[2]]))
  ].filter(Boolean);

  let a0 = 90;
  let a1 = -90;
  let o0 = 180;
  let o1 = -180;
  const expand = p => {
    if (p[0] < a0) a0 = p[0];
    if (p[0] > a1) a1 = p[0];
    if (p[1] < o0) o0 = p[1];
    if (p[1] > o1) o1 = p[1];
  };
  lines.forEach(l => l.forEach(expand));
  pts.forEach(expand);
  if (a0 > a1 || o0 > o1) return (LIST = []);
  a0 -= 0.2;
  a1 += 0.2;
  o0 -= 0.2;
  o1 += 0.2;

  for (let z = 5; z <= 8; z++) {
    for (let x = tx(o0, z); x <= tx(o1, z); x++) {
      for (let y = ty(a1, z); y <= ty(a0, z); y++) add(z, x, y);
    }
  }
  lines.forEach(l =>
    l.forEach((p, i) => {
      if (i % 6 === 0 || i === l.length - 1) {
        box(p[0], p[1], 22, 9);
        box(p[0], p[1], 12, 10);
        box(p[0], p[1], 6, 11);
      }
    })
  );
  lines.forEach(l =>
    l.forEach((p, i) => {
      if (i % 4 === 0 || i === l.length - 1) box(p[0], p[1], 2.2, 12);
    })
  );
  pts.forEach(p => {
    box(p[0], p[1], 2.2, 13);
    box(p[0], p[1], 1.0, 14);
    box(p[0], p[1], 0.6, 15);
  });
  return (LIST = [...set]);
}

export function updOff() {
  const el = document.getElementById('offb');
  if (!el) return;
  const pctEl = el.querySelector('.off-pct');
  const meta = offMeta();
  let sv = null;
  try {
    sv = JSON.parse(lsGet(meta.key, meta.fallback) || 'null');
  } catch (e) {}

  el.classList.remove('done', 'run', 'paused');
  el.removeAttribute('aria-pressed');
  if (RUN) {
    const n = (LIST && LIST.length) || 1;
    const pct = Math.min(100, Math.max(0, (done / n) * 100));
    const pctInt = Math.floor(pct);
    el.classList.add('run');
    el.setAttribute('aria-pressed', 'true');
    el.style.setProperty('--p', pct.toFixed(1) + '%');
    if (pctEl) pctEl.textContent = `${pctInt}%`;
    const lbl = `Сохраняю карту… ${pctInt}% (${mb(bytes)}) · нажмите для паузы`;
    el.title = lbl;
    el.setAttribute('aria-label', lbl);
    return;
  }

  if (sv && sv.full) {
    el.classList.add('done');
    el.setAttribute('aria-pressed', 'true');
    el.style.setProperty('--p', '100%');
    if (pctEl) pctEl.textContent = '';
    const lbl = `Карта сохранена для офлайна (${mb(sv.b)}${sv.fail ? ` · ${sv.fail} ошиб.` : ''})`;
    el.title = lbl;
    el.setAttribute('aria-label', lbl);
  } else if (sv && sv.n) {
    const pct = Math.min(100, Math.max(0, (sv.done / sv.n) * 100));
    const pctInt = Math.floor(pct);
    el.classList.add('paused');
    el.style.setProperty('--p', pct.toFixed(1) + '%');
    if (pctEl) pctEl.textContent = `${pctInt}%`;
    const lbl = `Пауза · ${pctInt}% — нажмите, чтобы продолжить сохранение карты`;
    el.title = lbl;
    el.setAttribute('aria-label', lbl);
  } else {
    el.style.setProperty('--p', '0%');
    if (pctEl) pctEl.textContent = '';
    const estMb = LIST ? Math.max(1, Math.round((LIST.length * 18) / 1024)) : meta.estMb;
    const lbl = `Сохранить карту для офлайна (~${estMb} МБ)`;
    el.title = lbl;
    el.setAttribute('aria-label', lbl);
  }
}

export async function offToggle() {
  if (RUN) {
    RUN = false;
    updOff();
    return;
  }
  const native = isNativeApp();
  if (!native && (!SWOK || !('caches' in window))) {
    showToast(
      window.top !== window
        ? 'Офлайн-сохранение работает на опубликованном сайте, не в предпросмотре'
        : 'Офлайн-режим работает только на https-версии сайта',
      4000
    );
    return;
  }
  if (!navigator.onLine) {
    showToast('Нет сети — сохраните карту, когда появится интернет', 4000);
    return;
  }
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().catch(() => {});
  }

  const meta = offMeta();
  const runToken = ++_offRunSeq;
  RUN = true;
  done = 0;
  bytes = 0;
  fail = 0;
  let i = 0;
  const L = tileList();
  updOff();

  // Inside Android EurotourApp, MainActivity.handleTile() already persists tiles
  // to native files/tiles/, so avoid redundant JS CacheStorage writes.
  let c = null;
  try {
    c = native ? null : await caches.open('tiles-pre');
  } catch (e) {
    if (runToken === _offRunSeq) {
      RUN = false;
      updOff();
      showToast('Не удалось открыть хранилище кэша', 4000);
    }
    return;
  }
  if (!RUN || runToken !== _offRunSeq) {
    if (runToken === _offRunSeq) updOff();
    return;
  }
  const t = S.curTile ? S.curTile() : { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', st: 'osm', sd: 'abc' };

  const sd = t.sd || 'abc';
  const tileUrl = (z, x, y, n) =>
    t.url
      .replace('{s}', sd[n % sd.length])
      .replace('{r}', '')
      .replace('{z}', z)
      .replace('{x}', x)
      .replace('{y}', y);

  const worker = async () => {
    while (RUN && runToken === _offRunSeq && i < L.length) {
      const j = i++;
      const [z, x, y] = L[j].split('/');
      const key = TKEY(t.st, z, x, y);
      if (c) {
        const hit = await c.match(key);
        if (runToken !== _offRunSeq) return;
        if (hit) {
          bytes += +(hit.headers.get('x-size') || 0);
          done++;
          if (done % 25 === 0) updOff();
          continue;
        }
      }
      const t0 = Date.now();
      try {
        const r = await fetch(tileUrl(z, x, y, j), {
          mode: 'cors',
          cache: 'no-store',
          credentials: 'omit'
        });
        if (runToken !== _offRunSeq) return;
        if (r.ok) {
          const b = await r.blob();
          if (runToken !== _offRunSeq) return;
          bytes += b.size;
          if (c) {
            await c.put(
              key,
              new Response(b, {
                headers: { 'content-type': b.type || 'image/png', 'x-size': String(b.size) }
              })
            );
          }
        } else {
          fail++;
        }
      } catch (e) {
        if (runToken !== _offRunSeq) return;
        fail++;
        if (!navigator.onLine) RUN = false;
      }
      if (runToken !== _offRunSeq) return;
      done++;
      const elapsed = Date.now() - t0;
      if (done % (native && elapsed < 25 ? 20 : 1) === 0 || done === L.length) updOff();
      // Skip throttle sleep when native WebView served an already-cached tile instantly
      if (!(native && elapsed < 25)) {
        const w = 420 - elapsed;
        if (w > 0) await new Promise(r => setTimeout(r, w));
      }
    }
  };

  await Promise.all([worker(), worker()]);
  if (runToken !== _offRunSeq) return;
  const ok = done - fail;
  const full = L.length > 0 && done >= L.length && ok > 0 && fail < L.length * 0.2;
  if (done > 0) {
    lsSet(meta.key, JSON.stringify({ n: L.length, done, b: bytes, fail, full, t: Date.now() }));
  }
  RUN = false;
  updOff();
  showToast(
    full
      ? `Карта сохранена: ${mb(bytes)}. Без сети откроется с экрана «Домой» или по ссылке`
      : done >= L.length
        ? `Не удалось сохранить карту (${fail} ошибок из ${L.length})`
        : 'Сохранение приостановлено',
    4000
  );
}

export function initOffline() {
  const offb = document.getElementById('offb');
  if (offb && !offb.onclick) offb.onclick = offToggle;
  if (_offInited) {
    updOff();
    return;
  }
  _offInited = true;
  if (SWOK) {
    const hadController = !!navigator.serviceWorker.controller;
    let prompted = false;
    const promptReload = () => {
      if (prompted) return;
      prompted = true;
      showToast('Доступна новая версия · нажмите, чтобы обновить', 8000, () => location.reload());
    };
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController) promptReload();
    });
    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then(reg => {
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', () => {
            if (nw.state === 'activated' && hadController) promptReload();
          });
        });
      })
      .catch(() => {});
  }

  // Add-to-Home-Screen banner (with alps_a2hs fallback migration)
  const std =
    matchMedia('(display-mode: standalone)').matches ||
    navigator.standalone ||
    isNativeApp();
  let bip = null;
  const a = document.getElementById('a2hs');
  const ab = document.getElementById('a2b');
  const at = document.getElementById('a2t');
  if (a && ab && at) {
    const ios =
      /iphone|ipad|ipod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (ios) {
      at.textContent =
        'Добавьте на экран «Домой», чтобы карта работала без сети: «Поделиться» → «На экран „Домой“»';
    }
    addEventListener('beforeinstallprompt', e => {
      e.preventDefault();
      bip = e;
      ab.textContent = 'Установить';
    });
    ab.onclick = async () => {
      if (bip) {
        bip.prompt();
        try {
          await bip.userChoice;
        } catch (e) {}
        bip = null;
      }
      a.classList.remove('on');
      lsSet('eurotour_a2hs', '1');
    };
    if (
      SWOK &&
      !std &&
      matchMedia('(pointer:coarse)').matches &&
      !lsGet('eurotour_a2hs', 'alps_a2hs')
    ) {
      setTimeout(() => {
        if (!document.querySelector('#sheet.on')) a.classList.add('on');
      }, 2500);
    }
  }

  updOff();
}
