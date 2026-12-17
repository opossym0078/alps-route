// Eurotour · Static JSON loaders (critical + background lazy) & itinerary/place helpers

import { decodePoly5, hv, rtPts } from './geo.js';
import { svgI } from './icons.js';
import { escH } from './state.js';

export const D = {
  B: [],
  DAYPLAN: {},
  NAME: {},
  PARK: {},
  PLACE_CC: {},
  MVD: new Set(),
  TRN_DAY: {},
  L_END: null,
  AIR_IN: [49.0097, 2.5479],
  AIR_OUT: [47.4394, 19.2619],

  POLYLINES: {},
  ROUTES: [],
  DAYR: {},
  STRIP_GRAD: {},
  WALK: [],
  LIFT: [],
  LEGL: {},
  XFER: {},
  ELEV: {},

  DESC: {},
  PRICE: {},
  MAPS_URL: {},
  SITE: {},
  SITE_LABEL: {},
  TICKET: {},
  PARK_INFO: {},
  PARK_DATA: {},
  MENU: {},

  VIEWPOINTS: {},
  VP_MAP: {},

  BORDER: {},
  HNOTE: {},
  AM_MAP: {},
  TM_MAP: {},
  BK: [],
  CHECKLIST: [],
  GUIDE_SECS: [],

  BASEMAP: null,

  routeAll: [],
  DKEYS: [],
  IDX: {},
  TOT_KM: 0,
  TOT_KM_S: '0',

  coreLoaded: false,
  placesExtraLoaded: false,
  viewpointsLoaded: false,
  guideLoaded: false,
  basemapLoaded: false
};

async function fetchJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${path}`);
  return res.json();
}

function hydrateSeg(sg, polylines) {
  if (!sg) return sg;
  if (!sg.p && sg.ref && polylines[sg.ref]) {
    sg.p = decodePoly5(polylines[sg.ref]);
  } else if (!sg.p && typeof sg.poly === 'string') {
    sg.p = decodePoly5(sg.poly);
  }
  return sg;
}

export async function loadCoreData() {
  if (D.coreLoaded) return D;
  const [it, rt] = await Promise.all([
    fetchJson('./data/itinerary.json'),
    fetchJson('./data/routes.json')
  ]);

  D.B = it.B || [];
  D.DAYPLAN = it.DAYPLAN || {};
  D.NAME = it.NAME || {};
  D.PARK = it.PARK || {};
  D.PLACE_CC = it.PLACE_CC || {};
  D.MVD = new Set(it.MVD || []);
  D.TRN_DAY = it.TRN_DAY || {};
  D.L_END = it.L_END || null;
  if (it.AIR_IN) D.AIR_IN = it.AIR_IN;
  if (it.AIR_OUT) D.AIR_OUT = it.AIR_OUT;

  const polylines = rt.polylines || {};
  D.POLYLINES = polylines;

  D.ROUTES = (rt.routes || []).map(r => {
    if (Array.isArray(r)) return { s: [{ p: r }], xf: [] };
    return {
      ...r,
      s: (r.s || []).map(sg => hydrateSeg({ ...sg }, polylines)),
      xf: r.xf || []
    };
  });

  const dayr = {};
  for (const [k, v] of Object.entries(rt.dayr || {})) {
    dayr[k] = {
      ...v,
      s: (v.s || []).map(sg => hydrateSeg({ ...sg }, polylines))
    };
  }
  D.DAYR = dayr;
  D.STRIP_GRAD = rt.stripGrad || {};

  D.WALK = (rt.walk || []).map(w => ({
    ...w,
    c: Array.isArray(w.c) ? w.c : decodePoly5(w.poly)
  }));

  D.LIFT = (rt.lift || []).map(lf => ({
    ...lf,
    c: Array.isArray(lf.c) ? lf.c : decodePoly5(lf.poly)
  }));

  D.LEGL = rt.legl || {};
  D.XFER = rt.xfer || {};
  D.ELEV = rt.elev || {};

  D.B.forEach((b, i) => {
    b.x = [];
    b.all = [...b.en, ...b.pl];
    b.route = D.ROUTES[i] || { s: [], xf: [] };
    b.days.forEach(d => {
      d.mv = D.MVD.has(d.d);
      if (D.AM_MAP[d.d]) d.am = D.AM_MAP[d.d];
      if (D.TM_MAP[d.d]) d.tm = D.TM_MAP[d.d];
    });
  });

  D.routeAll = D.B.flatMap(b => rtPts(b.route));
  D.DKEYS = Object.keys(D.DAYPLAN);
  _chronCache.clear();
  D.IDX = {};
  D.B.forEach((b, bi) => {
    b.all.forEach((s, si) => {
      if (!D.IDX[s[0]]) D.IDX[s[0]] = { bi, si, s };
    });
  });

  D.TOT_KM = Object.values(D.DAYR).reduce((a, r) => a + ((r && r.km) || 0), 0);
  D.TOT_KM_S = String(D.TOT_KM).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  D.coreLoaded = true;
  return D;
}

let _placesExtraPromise = null;
export function ensurePlacesExtra() {
  if (D.placesExtraLoaded) return Promise.resolve(D);
  if (!_placesExtraPromise) {
    _placesExtraPromise = fetchJson('./data/places-extra.json')
      .then(j => {
        D.DESC = j.DESC || {};
        D.PRICE = j.PRICE || {};
        D.MAPS_URL = j.MAPS_URL || {};
        D.SITE = j.SITE || {};
        D.SITE_LABEL = j.SITE_LABEL || {};
        D.TICKET = j.TICKET || {};
        D.PARK_INFO = j.PARK_INFO || {};
        D.PARK_DATA = j.PARK_DATA || {};
        D.MENU = j.MENU || {};
        D.placesExtraLoaded = true;
        return D;
      })
      .catch(err => {
        _placesExtraPromise = null;
        throw err;
      });
  }
  return _placesExtraPromise;
}

let _viewpointsPromise = null;
export function ensureViewpoints() {
  if (D.viewpointsLoaded) return Promise.resolve(D);
  if (!_viewpointsPromise) {
    _viewpointsPromise = fetchJson('./data/viewpoints.json')
      .then(j => {
        D.VIEWPOINTS = j.VIEWPOINTS || {};
        D.VP_MAP = {};
        Object.entries(D.VIEWPOINTS).forEach(([d, a]) => {
          (a || []).forEach(v => {
            D.VP_MAP[v.id] = { v, d };
          });
        });
        D.viewpointsLoaded = true;
        return D;
      })
      .catch(err => {
        _viewpointsPromise = null;
        throw err;
      });
  }
  return _viewpointsPromise;
}

let _guidePromise = null;
export function ensureGuide() {
  if (D.guideLoaded) return Promise.resolve(D);
  if (!_guidePromise) {
    _guidePromise = fetchJson('./data/guide.json')
      .then(j => {
        D.BORDER = j.BORDER || {};
        D.HNOTE = j.HNOTE || {};
        D.AM_MAP = j.AM_MAP || {};
        D.TM_MAP = j.TM_MAP || {};
        D.BK = j.BK || [];
        D.CHECKLIST = j.CHECKLIST || [];
        D.GUIDE_SECS = j.GUIDE_SECS || [];
        D.B.forEach(b => {
          b.days.forEach(d => {
            if (D.AM_MAP[d.d]) d.am = D.AM_MAP[d.d];
            if (D.TM_MAP[d.d]) d.tm = D.TM_MAP[d.d];
          });
        });
        D.guideLoaded = true;
        return D;
      })
      .catch(err => {
        _guidePromise = null;
        throw err;
      });
  }
  return _guidePromise;
}

let _basemapPromise = null;
export function ensureBasemap() {
  if (D.basemapLoaded) return Promise.resolve(D.BASEMAP);
  if (!_basemapPromise) {
    _basemapPromise = fetchJson('./data/basemap.json')
      .then(j => {
        D.BASEMAP = j;
        D.basemapLoaded = true;
        return j;
      })
      .catch(err => {
        _basemapPromise = null;
        throw err;
      });
  }
  return _basemapPromise;
}

// Precomputed country lookup helpers (zero runtime polygon checks)
export function ctB(i) {
  return (D.B[i] && D.B[i].cc) || 'fr';
}

export function ctP(s, i) {
  return (s && D.PLACE_CC[s[0]]) || ctB(i);
}

export function ctOfPlace(name, fallbackCc = 'fr') {
  return (name && D.PLACE_CC[name]) || fallbackCc || 'fr';
}

export function ccForCoord(ll, segs, xfers, fallbackCc = 'fr') {
  if (Array.isArray(xfers)) {
    for (const x of xfers) {
      if (x && x.ll && x.cc && hv(ll, x.ll) < 0.5) return x.cc;
    }
  }
  if (Array.isArray(segs)) {
    let bestD = Infinity;
    let bestCc = null;
    for (const sg of segs) {
      const pts = sg && sg.p;
      if (!pts || !pts.length || !Array.isArray(sg.cs)) continue;
      for (let i = 0; i < pts.length; i++) {
        const d = hv(ll, pts[i]);
        if (d < bestD) {
          bestD = d;
          for (const [cc, a, b] of sg.cs) {
            if (i >= a && i <= b) {
              bestCc = cc;
              break;
            }
          }
        }
      }
    }
    if (bestCc) return bestCc;
  }
  return fallbackCc || 'fr';
}

// Naming, date, itinerary & chronological helpers
export const nm = n => D.NAME[n] || n;
export const shortN = n => String(n).split(' · ')[0];
export const nw = n => (n == 1 ? 'ночь' : n < 5 ? 'ночи' : 'ночей');
export const monFull = k => (k.endsWith('.01') ? 'января' : 'февраля');
export const monShort = k => (k.endsWith('.01') ? 'янв' : 'фев');

export function coD(i) {
  return i < D.B.length - 1
    ? D.B[i + 1].days[0].d
    : D.B[i].days[D.B[i].days.length - 1].d;
}

export function legB(i) {
  return i === D.B.length ? D.L_END : D.B[i];
}

export function dayObj(k) {
  const p = D.DAYPLAN[k];
  return p && D.B[p.b] && D.B[p.b].days.find(x => x.d === k);
}

export function stopsOf(k) {
  const dp = D.DAYPLAN[k];
  if (!dp) return [];
  return dp.s
    .filter(t => t[0] !== '#')
    .map(t => {
      const walk = t[0] === '~';
      const n = walk ? t.slice(1) : t;
      if (n[0] === '@') {
        const bi = +n.slice(1);
        return { ll: D.B[bi].ll, base: bi, n: shortN(D.B[bi].n) };
      }
      const r = D.IDX[n];
      return r ? { ll: [r.s[1], r.s[2]], bi: r.bi, si: r.si, s: r.s, n, walk } : null;
    })
    .filter(Boolean);
}

export const WALK_DAY_KM = k => D.WALK.filter(w => w.d === k).reduce((a, w) => a + (w.km || 0), 0);
export const WALK_DAY_UP = k => D.WALK.filter(w => w.d === k && (w.up || 0) > 50).reduce((a, w) => a + w.up, 0);

export function liftLabel(lf) {
  if (!lf) return '';
  const base = String(lf.t || '');
  if (/[↑↓]/.test(base)) return base;
  if (lf.up > 0) return `${base} · ↑${lf.up} м`;
  if (lf.dn > 0) return `${base} · ↓${lf.dn} м`;
  return base;
}

const _chronCache = new Map();

export function chron(s) {
  const n = s[0];
  const key = n + '|' + (s[4] || '');
  const hit = _chronCache.get(key);
  if (hit) return hit;
  const pos = k => (D.DAYPLAN[k] ? D.DAYPLAN[k].s.findIndex(x => x.replace(/^~/, '') === n) : -1);
  const m = String(s[4]).match(/(\d+)(?:–\d+)?\.(0[12])/);
  const k0 = m ? m[1] + '.' + m[2] : null;
  let res;
  if (k0 && pos(k0) >= 0) {
    res = [D.DKEYS.indexOf(k0), pos(k0)];
  } else {
    for (let d = 0; d < D.DKEYS.length; d++) {
      const p = pos(D.DKEYS[d]);
      if (p >= 0) {
        res = [d, p];
        break;
      }
    }
    if (!res) {
      const d = k0 ? D.DKEYS.indexOf(k0) : -1;
      res = [d < 0 ? 99 : d, 999];
    }
  }
  _chronCache.set(key, res);
  return res;
}

export function byC(x, y) {
  const a = chron(x);
  const c = chron(y);
  return a[0] - c[0] || a[1] - c[1];
}

export function ownB(s, i) {
  const k = D.DKEYS[chron(s)[0]];
  return !k || D.DAYPLAN[k].b === i;
}

export function kindOf(n, i) {
  if (D.B[i].en.some(s => s[0] === n)) return 'to';
  const nx = legB(i + 1);
  if (nx && nx.en.some(s => s[0] === n)) return 'from';
  return 'base';
}

export function kLabel(k, i) {
  if (k === 'to') {
    const leg = D.B[i].leg || {};
    const ic = i === 0 || leg.trn ? 'trn' : leg.bus ? 'bus' : 'car';
    return svgI(ic) + 'В дороге · ' + (i ? shortN(D.B[i - 1].n) : 'аэропорт') + ' → ' + shortN(D.B[i].n);
  }
  if (k === 'from') {
    const nx = legB(i + 1);
    const leg = (nx && nx.leg) || {};
    const ic = leg.bus ? 'bus' : leg.trn ? 'trn' : 'car';
    return svgI(ic) + 'В дороге · ' + shortN(D.B[i].n) + ' → ' + shortN(nx.n);
  }
  return svgI('bed') + 'Из базы · ' + shortN(D.B[i].n);
}

// v13 Upgraded Location Card & Viewpoint helpers
export function siteHost(u) {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch (e) {
    return '';
  }
}

export const gSearchU = q =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(String(q || '').trim())}`;

export const gDirU = q =>
  `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(String(q || '').trim())}`;

export const gm = s => (D.MAPS_URL && D.MAPS_URL[s[0]]) || s[7] || gSearchU(s[0]);
export const shortOf = s => (D.DESC[s[0]] || [])[0] || s[6];

export function shortBadge(s, mx = 18) {
  s = String(s || '').trim();
  if (!s || s.length <= mx) return s;
  const par = s.match(/\((~?≈?(?:€|CHF|Ft|\d)[^)]{1,14})\)/);
  const pre = s.split(/\s*[(/·;,]/)[0].trim();
  if (pre && pre.length <= mx) return pre;
  if (par && par[1] && par[1].length <= mx) return par[1];
  return pre || s;
}

export function parkShortPrice(s, mx = 24) {
  s = String(s || '').trim();
  if (!s) return '';
  if (s.length <= mx) return s;
  const mUnit = s.match(
    /(?:~|≈)?(?:(?:€|CHF)\s*\d[\d.,–-]*\s*\/\s*(?:\d+\s*(?:мин|ч|день|дн\.?)|ч|день|сутки)|\d[\d\s.,–-]*\s*(?:Ft|HUF)\s*\/\s*(?:ч|день|сутки))/i
  );
  if (mUnit && mUnit[0].trim().length <= mx) return mUnit[0].trim();
  const mCur = s.match(/(?:~|≈)?(?:(?:€|CHF)\s*\d[\d.,–-]*|\d[\d\s.,–-]*\s*(?:Ft|HUF))/i);
  if (mCur && mCur[0].trim().length <= mx) return mCur[0].trim();
  return shortBadge(s, mx);
}

export function parseParkInfoStr(str) {
  if (!str || typeof str !== 'string') return null;
  const parts = str.split(' · ').map(x => x.trim()).filter(Boolean);
  if (!parts.length) return null;
  const n = parts[0];
  let paid = null;
  let p = '';
  const notes = [];
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    if (/^бесплатно$/i.test(part)) {
      paid = 0;
      continue;
    }
    if (
      /^(?:~|≈|веч\.\s*|Lochtarif\s+)?(?:€|CHF)\s*\d/i.test(part) ||
      /\b\d[\d\s.,–-]*\s*(?:Ft|HUF)\b/i.test(part)
    ) {
      if (!p && part.length <= 28) {
        p = part;
        paid = 1;
        continue;
      }
    }
    notes.push(part);
  }
  if (paid == null && /^бесплатн/i.test(n)) paid = 0;
  return { n, paid, p, note: notes.join(' · ') };
}

export function getParkData(name, ll) {
  if (name && D.PARK_DATA && D.PARK_DATA[name]) return D.PARK_DATA[name];
  if (name && D.PARK_INFO && D.PARK_INFO[name]) {
    const parsed = parseParkInfoStr(D.PARK_INFO[name]);
    if (parsed && ll && D.PARK_DATA) {
      let best = null;
      let bd = 0.15;
      for (const k in D.PARK_DATA) {
        const p = D.PARK_DATA[k];
        if (p && p.ll) {
          const d = hv(ll, p.ll);
          if (d < bd) {
            bd = d;
            best = p;
          }
        }
      }
      if (best) return { ...best, note: parsed.note || best.note };
    }
    return parsed;
  }
  if (!ll || !D.PARK_DATA) return null;
  let best = null;
  let bd = 0.35;
  for (const k in D.PARK_DATA) {
    const p = D.PARK_DATA[k];
    if (p && p.ll) {
      const d = hv(ll, p.ll);
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
  }
  return best;
}

export function renderTicketObj(t, icon) {
  if (!t) return '';
  const isFood = icon === 'fod' || icon === 'cof';
  const p = String(t.p || '').trim();
  const isPureFree =
    !!t.f && (!p || /^бесплатно$/i.test(p) || /^0\s*(?:€|eur|chf|huf|ft)?$/i.test(p));
  const subArr = [];
  if (t.d) subArr.push(t.d);
  if (t.n && (!t.d || !t.d.toLowerCase().includes(t.n.toLowerCase()))) subArr.push(t.n);
  const sub = subArr.length ? `<div class="pop-sub">${escH(subArr.join(' · '))}</div>` : '';
  if (isPureFree) {
    return `<div class="pop-box pop-tkt is-free${sub ? '' : ' compact'}"><div class="pop-ico">${svgI('tkt', '')}</div><div class="pop-tx"><div class="pop-top"><span class="pop-lbl">Вход</span><span class="pop-badge free">Бесплатно</span></div>${sub}</div></div>`;
  }
  const freeTag =
    t.f && p && !/^бесплатно/i.test(p) ? '<span class="pop-badge free">Бесплатно</span>' : '';
  const lbl = isFood ? 'Чек' : t.f ? 'Вход' : t.r === 0 ? 'Билет (опц.)' : 'Билет';
  const paidBadge = p ? `<span class="pop-badge">${escH(p)}</span>` : '';
  return `<div class="pop-box pop-tkt"><div class="pop-ico">${svgI(isFood ? icon : 'tkt', '')}</div><div class="pop-tx"><div class="pop-top"><span class="pop-lbl">${lbl}</span>${freeTag}${paidBadge}</div>${sub}</div></div>`;
}

export function renderTicket(name, legacyPr, hasPark, icon) {
  const isFood = icon === 'fod' || icon === 'cof';
  const t = name && D.TICKET && D.TICKET[name];
  if (t) return renderTicketObj(t, icon);
  const pr = String(legacyPr || '').trim();
  if (!pr) return '';
  if (isFood && !/^бесплатно\b/i.test(pr)) {
    const m = pr.match(
      /^((?:~|≈)?(?:€|CHF)\s*[\d.,–-]+)(?:\s*\(([^)]+)\))?\s*(на двоих)?(?:\s*\((.+)\))?$/i
    );
    if (m) {
      const bdg = m[1].trim() + (m[3] ? ' / 2' : '');
      const subs = [];
      if (m[2]) subs.push(m[2].trim());
      if (m[4]) subs.push(m[4].trim());
      const sub = subs.length ? `<div class="pop-sub">${escH(subs.join(' · '))}</div>` : '';
      return `<div class="pop-box pop-tkt${sub ? '' : ' compact'}"><div class="pop-ico">${svgI(icon, '')}</div><div class="pop-tx"><div class="pop-top"><span class="pop-lbl">Чек</span><span class="pop-badge">${escH(bdg)}</span></div>${sub}</div></div>`;
    }
    return `<div class="pop-box pop-tkt"><div class="pop-ico">${svgI(icon, '')}</div><div class="pop-tx"><div class="pop-top"><span class="pop-lbl">Чек</span></div><div class="pop-sub" style="color:var(--color-neutral-900)">${escH(pr)}</div></div></div>`;
  }
  if (/^бесплатно$/i.test(pr)) {
    return `<div class="pop-box pop-tkt is-free compact"><div class="pop-ico">${svgI('tkt', '')}</div><div class="pop-tx"><div class="pop-top"><span class="pop-lbl">Вход</span><span class="pop-badge free">Бесплатно</span></div></div></div>`;
  }
  if (/^бесплатно\b/i.test(pr)) {
    let rest = pr
      .replace(/^бесплатно\s*[;,:·-]?\s*/i, '')
      .replace(/^\((.*)\)$/, '$1')
      .trim();
    if (
      hasPark &&
      /(?:парковк|гараж|parkhaus|parkplatz|congressgarage|filler|\bp[1-4]\b)/i.test(rest) &&
      !/(?:обед|кораблик|поезд|шахт|билет|турникет|башн|лифт|штамп|закрыт)/i.test(rest)
    ) {
      rest = '';
    }
    const sub = rest ? `<div class="pop-sub">${escH(rest)}</div>` : '';
    return `<div class="pop-box pop-tkt is-free${sub ? '' : ' compact'}"><div class="pop-ico">${svgI('tkt', '')}</div><div class="pop-tx"><div class="pop-top"><span class="pop-lbl">Вход</span><span class="pop-badge free">Бесплатно</span></div>${sub}</div></div>`;
  }
  return `<div class="pop-box pop-tkt"><div class="pop-ico">${svgI('tkt', '')}</div><div class="pop-tx"><div class="pop-top"><span class="pop-lbl">Стоимость</span></div><div class="pop-sub" style="color:var(--color-neutral-900)">${escH(pr)}</div></div></div>`;
}

export function renderParkBox(pk, pki, titleOverride) {
  if (!pk && !pki) return '';
  const pName = titleOverride || (pki && pki.n) || 'Парковка рядом';
  const paid = pki ? pki.paid : null;
  const pPrice = pki && pki.p ? String(pki.p).trim() : '';
  let badge = '';
  const subArr = [];
  if (paid === 1 || paid === true) {
    if (pPrice && pPrice.length <= 28) {
      badge = `<span class="pop-badge pk-paid">${escH(pPrice)}</span>`;
    } else if (pPrice) {
      const sp = parkShortPrice(pPrice, 24) || 'Платная';
      badge = `<span class="pop-badge pk-paid">${escH(sp)}</span>`;
      subArr.push(pPrice);
    } else {
      badge = '<span class="pop-badge pk-paid">Платная</span>';
    }
  } else if (paid === 0 || paid === false) {
    badge = '<span class="pop-badge free">Бесплатно</span>';
    if (pPrice && !/^бесплатно$/i.test(pPrice)) {
      const cleaned = pPrice
        .replace(/^бесплатно\s*/i, '')
        .replace(/^\((.*)\)$/, '$1')
        .trim();
      if (cleaned) subArr.push(cleaned);
    }
  } else if (pPrice) {
    if (pPrice.length <= 28) {
      badge = `<span class="pop-badge pk-paid">${escH(pPrice)}</span>`;
    } else {
      const sp = parkShortPrice(pPrice, 24);
      if (sp) badge = `<span class="pop-badge pk-paid">${escH(sp)}</span>`;
      subArr.push(pPrice);
    }
  }
  if (pki && pki.note && !subArr.some(x => x.toLowerCase() === pki.note.toLowerCase())) {
    subArr.push(pki.note);
  }
  const sub = subArr.length ? `<div class="pop-sub">${escH(subArr.join(' · '))}</div>` : '';
  return `<div class="pop-box pop-pk${sub ? '' : ' compact'}"><div class="pop-ico">${svgI('pkg', '')}</div><div class="pop-tx"><div class="pop-top"><span class="pop-pkn">${escH(pName)}</span>${badge}</div>${sub}</div></div>`;
}

export function vpMapUrl(v) {
  if (v && v.gm) return v.gm;
  return gSearchU((v && (v.en || v.n)) || 'Viewpoint');
}

export function vpParkUrl(v) {
  if (v && v.pku) return v.pku;
  const q = (v && (v.pkq || (v.pkp && v.pkp.n) || v.pkn || v.en || v.n)) || 'Parking';
  return gSearchU(String(q).replace(/\([^)]*\d+\.\d+[^)]*\)/g, '').trim());
}

export function vpParkObj(v) {
  if (!v) return null;
  if (v.pkp && typeof v.pkp === 'object') return v.pkp;
  if (typeof v.pkp === 'string' && v.pkp.trim()) {
    return { n: v.pkn || 'Парковка', paid: !/бесплатн/i.test(v.pkp) ? 1 : 0, p: v.pkp.trim() };
  }
  if (v.pkn) return parseParkInfoStr(v.pkn) || { n: v.pkn };
  return null;
}
