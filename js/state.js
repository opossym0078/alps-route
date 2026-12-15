// Eurotour · Shared runtime state, DOM helpers, storage migration & toast

export const $ = s => document.querySelector(s);

export const ACC = '#2663a8';
export const DARK = () => document.documentElement.dataset.theme === 'dark';
export const CAS = () => (DARK() ? '#1c1917' : '#fff');
export const CV = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
export const CC = c => CV('--c-' + c) || ACC;
export const WIDE = () => matchMedia('(min-width:760px)').matches;
export const RM = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export const esc = s =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const escH = v =>
  String(v == null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const escAttr = escH;

export const iso = d => {
  const [dd, mm] = d.split('.');
  return `2027-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
};

export const dtf = t => {
  const d = new Date(t);
  const p = n => String(n).padStart(2, '0');
  return p(d.getDate()) + '.' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
};

export const TD0 = (() => {
  const q = new URLSearchParams(location.search).get('today');
  const n = q ? new Date(q + 'T12:00') : new Date();
  if (n.getFullYear() !== 2027) return null;
  if (n.getMonth() === 0 && n.getDate() >= 20) return n.getDate() + '.01';
  if (n.getMonth() === 1 && n.getDate() <= 8) return n.getDate() + '.02';
  return null;
})();

export const TODAY = TD0;

export const QN = new URLSearchParams(location.search).get('now');

export const NOWM = () => {
  if (QN) {
    const m = /^(\d{1,2}):(\d\d)$/.exec(QN);
    if (m) return +m[1] * 60 + +m[2];
  }
  if (new URLSearchParams(location.search).get('today')) return 12 * 60;
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
};

export const isPast = k => !!TD0 && iso(k) < iso(TD0);

export function lsGet(key, fallbackKey) {
  try {
    const v = localStorage.getItem(key);
    if (v != null) return v;
    if (fallbackKey) return localStorage.getItem(fallbackKey);
  } catch (e) {}
  return null;
}

export function lsSet(key, val) {
  try {
    localStorage.setItem(key, val);
  } catch (e) {}
}

let _toastTimer = null;
export function showToast(msg, duration = 3800, onClick = null) {
  const el = document.getElementById('gtoast');
  if (!el) return;
  el.textContent = msg;
  el.style.pointerEvents = onClick ? 'auto' : '';
  el.style.cursor = onClick ? 'pointer' : '';
  el.onclick = onClick
    ? () => {
        el.classList.remove('on');
        onClick();
      }
    : null;
  el.classList.add('on');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => {
    el.classList.remove('on');
    el.onclick = null;
    el.style.pointerEvents = '';
    el.style.cursor = '';
  }, duration);
}

export function animateEl(el, delay = 0) {
  if (!el || RM()) return;
  if (el.classList.contains('an')) {
    el.classList.remove('an');
    void el.offsetWidth;
  }
  if (delay != null) el.style.animationDelay = delay + 'ms';
  el.classList.add('an');
  el.addEventListener(
    'animationend',
    () => {
      el.classList.remove('an');
      el.style.animationDelay = '';
      el.style.removeProperty('--dx');
      el.style.removeProperty('--dy');
    },
    { once: true }
  );
}

export function setCtry(c) {
  document.documentElement.dataset.ctry = c || 'fr';
}

export const S = {
  map: null,
  rdStatic: null,
  lyrRoute: null,
  lyrSights: null,
  lyrBases: null,
  lyrView: null,
  GREY: '#9b9797',
  GREY4: '#bab6b6',
  cur: 0,
  topH: 90,
  cardsH: 220,
  SW: 0,
  DAY: null,
  LEG: false,
  LEGM: null,
  LEGD: false,
  VP_ON: lsGet('eurotour_vp') !== '0',
  BT: [],
  TRIMS: [],
  CARD: [],
  SEQ: [],
  ch: '',
  SELT: null,
  PREV: null,
  POPLL: null,
  sb: 0,
  stab: 'pl',
  SLEG: 0,
  SDAY: null,
  SGUIDE: false,
  GTAB: 'chk',
  WX: null,
  WXERR: false,
  FLY_ANIM: true,
  G: false,
  lastDay: null,
  curTile: null,
  setTiles: null,
  paintBase: null,
  setBaseVis: null,
  actions: {}
};
