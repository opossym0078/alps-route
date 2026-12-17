// Eurotour · Bottom/side sheet (places, schedule, accommodation, guide, checklist & viewpoints)

import {
  S,
  $,
  WIDE,
  TODAY,
  TD0,
  NOWM,
  iso,
  lsGet,
  lsSet,
  escH,
  escAttr,
  animateEl,
  setCtry,
  showToast
} from './state.js';
import { svgI, WAI } from './icons.js';
import { sunset } from './geo.js';
import {
  D,
  isSingleBase,
  getTripSeq,
  ensurePlacesExtra,
  ensureGuide,
  ensureViewpoints,
  ctB,
  nm,
  shortN,
  nw,
  monFull,
  coD,
  dayObj,
  stopsOf,
  chron,
  byC,
  ownB,
  kindOf,
  kLabel,
  gm,
  shortOf,
  siteHost,
  shortBadge,
  parkShortPrice,
  getParkData,
  vpMapUrl,
  vpParkUrl,
  vpParkObj
} from './data.js';
import { dayWx, srcLinks, fmtD } from './weather.js';
import { showPop, syncVpBtn } from './map.js';

const GTABS = ['chk', 'ref', 'bk'];
const TABS = ['pl', 'days', 'home'];

let _PIDX = null;
const _PIDX_BY_BASE = new Map();
let _sheetSeq = 0;
let _sheetPopTimer = null;

export function resetSheetCache() {
  _PIDX = null;
  _PIDX_BY_BASE.clear();
  ++_sheetSeq;
  closeSheet();
}

export function wSwipe(el, fn) {
  if (!el) return;
  let acc = 0;
  let lock = 0;
  let tm;
  el.addEventListener(
    'wheel',
    e => {
      if (e.ctrlKey || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault();
      if (Date.now() < lock) return;
      acc += e.deltaX;
      clearTimeout(tm);
      tm = setTimeout(() => {
        acc = 0;
      }, 200);
      if (Math.abs(acc) > 70) {
        const d = acc > 0 ? 1 : -1;
        acc = 0;
        lock = Date.now() + 700;
        fn(d);
      }
    },
    { passive: false }
  );
}

export function nowRow(k) {
  if (k !== TD0) return -1;
  const d = dayObj(k);
  if (!d) return -1;
  const m = NOWM();
  let x = -1;
  d.r.forEach((q, i) => {
    const t = /^(\d\d):(\d\d)$/.exec(q[0]);
    if (t && +t[1] * 60 + +t[2] <= m) x = i;
  });
  return x;
}

const clnR = t => String(t).replace(/<[^>]+>/g, '').split(' · ')[0];

export function nowLine(k) {
  const d = dayObj(k);
  if (!d) return '';
  const r = d.r;
  const i = nowRow(k);
  let nx = null;
  for (let j = i + 1; j < r.length; j++) {
    if (/^\d\d:\d\d$/.test(r[j][0])) {
      nx = r[j];
      break;
    }
  }
  if (i < 0) return nx ? `<b>Далее</b>${nx[0]} · ${clnR(nx[1])}` : '';
  return `<b>Сейчас</b>${clnR(r[i][1])}${nx ? ` <span>· далее ${nx[0]} ${clnR(nx[1])}</span>` : ''}`;
}

function chkKeys() {
  const t = S.TRIP;
  return [(t && t.chkKey) || 'eurotour_chk_v3', t ? t.chkFallback : 'alps_chk_v3'];
}

function chkState() {
  const [key, fb] = chkKeys();
  try {
    return JSON.parse(lsGet(key, fb) || '{}');
  } catch (e) {
    return {};
  }
}

function setChk(id, v) {
  const [key] = chkKeys();
  const s = chkState();
  if (v) s[id] = 1;
  else delete s[id];
  lsSet(key, JSON.stringify(s));
}

function setSheetTabs(mode) {
  const tb = $('#tabs');
  if (!tb) return;
  if (mode === 'guide') {
    tb.style.display = '';
    tb.innerHTML =
      '<button data-g="chk">Чеклист</button><button data-g="ref">Справочник</button><button data-g="bk">Брони</button>';
  } else {
    tb.innerHTML =
      '<button data-t="pl">Места</button><button data-t="days">Расписание</button><button data-t="home">Жильё</button>';
  }
}

function animateSheetBody() {
  const sbd = $('#sbody');
  if (!sbd) return;
  [...sbd.children].slice(0, 16).forEach((c, i) => animateEl(c, i * 18));
}

export const lnk = s =>
  String(s || '')
    .replace(
      /\+\d[\d ]{7,}\d/g,
      p =>
        `<a class="wa" href="https://wa.me/${p.replace(/[^\d]/g, '')}" target="_blank" rel="noopener" aria-label="WhatsApp ${p}">${WAI}${p}</a>`
    )
    .replace(/[\w.-]+@[\w.-]+\.[a-z]{2,}/gi, m => `<a href="mailto:${m}">${m}</a>`)
    .replace(
      /\b((?:https?:\/\/)?(?:[a-z0-9-]+\.)+(?:com\.tr|gov\.tr|org\.tr|net\.tr|fr|de|ch|at|it|hu|li|tr|ist|istanbul|az|ru|com|eu|org|net|info|swiss|wien|tirol|coffee)(?:\/[\w./-]+)?)\b/gi,
      (m, u, off, str) => {
        const prev = str[off - 1];
        if (prev === '@' || prev === '"' || prev === "'" || prev === '/') return m;
        const href = /^https?:\/\//i.test(u) ? u : `https://${u}`;
        const label = u.replace(/^https?:\/\//i, '');
        return `<a href="${href}" target="_blank" rel="noopener">${label}</a>`;
      }
    );

const nD = k => String(k).replace(/^0/, '');

function bkBlock(ds) {
  const ns = ds.map(nD);
  const r = (D.BK || []).filter(x => ns.includes(nD(x[0])));
  return r.length
    ? `<div class="sd"><div class="sdh"><div class="sdd">${svgI('lnk', '')}</div><div class="sdt"><h4>Брони и слоты</h4><small>⏳ забронировать заранее</small></div></div>${r.map(x => `<div class="sr"><b>${x[0]}</b><span>${lnk(x[1])}</span></div>`).join('')}</div>`
    : '';
}

function pidx() {
  if (_PIDX) return _PIDX;
  _PIDX = [];
  D.B.forEach((b, bi) =>
    b.all.forEach((s, j) => {
      const v = new Set([s[0], nm(s[0])]);
      v.forEach(x => {
        if (x && x.length >= 5) _PIDX.push([x, bi, j]);
      });
    })
  );
  _PIDX.sort((a, c) => c[0].length - a[0].length);
  return _PIDX;
}

function pidxForBase(bi) {
  let list = _PIDX_BY_BASE.get(bi);
  if (!list) {
    list = pidx()
      .slice()
      .sort((a, c) => c[0].length - a[0].length || (c[1] === bi) - (a[1] === bi));
    _PIDX_BY_BASE.set(bi, list);
  }
  return list;
}

function chipify(tx, bi) {
  const used = [];
  const hits = [];
  const list = pidxForBase(bi);
  for (const [v, b, j] of list) {
    const k = tx.indexOf(v);
    if (k < 0) continue;
    const e = k + v.length;
    if (used.some(u => k < u[1] && e > u[0])) continue;
    if (hits.some(h => h.b === b && h.j === j)) continue;
    used.push([k, e]);
    hits.push({ k, e, b, j });
  }
  hits.sort((a, c) => a.k - c.k);
  let o = '';
  let p = 0;
  for (const h of hits) {
    const s = D.B[h.b].all[h.j];
    o +=
      lnk(tx.slice(p, h.k)) +
      `<button class="pc" data-b="${h.b}" data-j="${h.j}">${svgI(s[3], '')}${nm(s[0])}</button>`;
    p = h.e;
  }
  return o + lnk(tx.slice(p));
}

// Word-bounded transit regex (prevents false matches like Reiserer/Acherer -> RER)
const RAIL_RE = /\b(?:TGV|SBB|BOB|WAB|Railjet|RJX|WESTbahn|RER|S-Bahn|S3|S6|U1|U2|U4|M1|M2|M3|M4|M5|M6|M8|M11|M12|M13|M14|T1|T3|T5|F1|F2|Marmaray|Tünel|Express)\b|ÖBB|поезд|метро|трамвай|фуникулёр/i;
const BUS_RE = /\b(?:100E|Bus|Havaist)\b|автобус/i;
const BOAT_RE = /паром|Şehir Hatları|\b(?:BUDO|IDO|ferry)\b/i;

function sRow(r, bi, isNow) {
  let tx = r[1];
  let tag = '';
  const isBoat = r[2] && BOAT_RE.test(tx);
  const isRail = r[2] && !isBoat && RAIL_RE.test(tx);
  const isBus = r[2] && !isBoat && !isRail && BUS_RE.test(tx);
  if (r[2]) {
    const m = tx.match(
      /\s*·\s*((?:[≈~]?[\d.,–]+\s*(?:ч|мин)[^·]*·\s*)?[≈~]?[\d.,–]+\s*км|[≈~]?[\d.,–]+\s*(?:ч|мин)[^·]*)$/
    );
    if (m) {
      tag = `<em>${m[1].trim()}</em>`;
      tx = tx.slice(0, m.index);
    }
  }
  const modeIco = isBoat ? 'boat' : isBus ? 'bus' : isRail ? 'trn' : 'car';
  return `<div class="sr${r[2] ? ' dr' : ''}${isNow ? ' nw' : ''}"><b>${r[0]}</b><span>${r[2] ? `<i class="cr">${svgI(modeIco, '')}</i>` : ''}${chipify(tx, bi)}${tag}${isNow ? '<i class="nwb">сейчас</i>' : ''}</span></div>`;
}

function chkIn(b) {
  const o = b.h;
  if (!o) return '';
  const io = String(o.io).split(' / ')[0];
  return `<div class="chk">${svgI('bed', '')}<div><b>${o.n}</b><small>заезд ${io}${o.p ? ' · парковка: ' + o.p : ''}</small></div><a class="btn btn-secondary" href="${o.m}" target="_blank" rel="noopener">${svgI('pin')}На карте</a></div>`;
}

function sDay(bi, d) {
  const mv = d.mv;
  const ttl = d.t;
  const b = D.B[bi];
  const tzOff = S.TRIP && Number.isFinite(S.TRIP.tzOffset) ? S.TRIP.tzOffset : 1;
  const ss = sunset(d.d, b.ll, tzOff);
  const isLastSingle = isSingleBase() && D.DKEYS.length && d.d === D.DKEYS[D.DKEYS.length - 1];
  const isEuroLast = (!S.TRIP || S.TRIP.id === 'eurotour') && d.d === '8.02';
  const sub =
    (isEuroLast
      ? 'вылет из Будапешта (BUD)'
      : isLastSingle
        ? S.TRIP && S.TRIP.overview && S.TRIP.overview.outSub
          ? 'вылет · ' + S.TRIP.overview.outSub
          : 'вылет'
        : mv
          ? 'переезд · ночь: ' + shortN(b.n)
          : 'база: ' + shortN(b.n)) +
    ' · закат ' +
    ss;
  const f = S.WX && fmtD(S.WX.b[bi], iso(d.d));
  const ice =
    f && f.mn <= 1
      ? [
          isSingleBase()
            ? `<strong>Скользко утром.</strong> Ночью до ${f.mn}°: на брусчатке, ступенях и набережной возможна наледь — обувь с цепкой подошвой.`
            : `<strong>Гололёд.</strong> Ночью до ${f.mn}°: утром в тени и на перевалах возможен чёрный лёд — ехать плавно.`
        ]
      : [];
  const am = [...(d.am || []), ...ice];
  const br = D.BORDER[d.d];
  return `<div class="sd${d.d === TODAY ? ' today' : ''}" data-d="${d.d}"><div class="sdh"><div class="sdd"><b>${d.d.split('.')[0]}</b><small>${d.wd}</small></div><div class="sdt"><h4>${ttl}</h4><small>${sub}</small>${br ? `<div class="curb">${br}</div>` : ''}</div>${d.d === TODAY ? '<span class="tdy">сегодня</span>' : ''}</div>${am.length ? `<div class="tmr am">${svgI('srise', '')}<div><b>С утра</b>${am.map(t => `<span>${lnk(t)}</span>`).join('')}</div></div>` : ''}${dayWx(bi, d.d)}${d.r.map((r, ri) => sRow(r, bi, ri === nowRow(d.d))).join('')}${d.n ? `<div class="sn"><b>Важно</b><span>${lnk(d.n)}</span></div>` : ''}${D.MVD.has(d.d) ? chkIn(b) : ''}${d.tm ? `<div class="tmr">${svgI('moon', '')}<div><b>На завтра</b>${d.tm.map(t => `<span>${lnk(t)}</span>`).join('')}</div></div>` : ''}</div>`;
}

export function plRow(s, j, bi) {
  const isFood = s[3] === 'fod' || s[3] === 'cof';
  const tk = D.TICKET && D.TICKET[s[0]];
  const pki = getParkData(s[0], D.PARK[s[0]]);
  const siteAudit = D.SITE && D.SITE[s[0]];
  const siteMenu = D.MENU && D.MENU[s[0]];
  const site = siteAudit || siteMenu || '';
  let chip = '';
  if (tk) {
    const p = String(tk.p || '').trim();
    const isF =
      !!tk.f && (!p || /^бесплатно$/i.test(p) || /^0\s*(?:€|eur|chf|huf|ft|₺|try|tl)?$/i.test(p));
    const lbl = isF ? 'Бесплатно' : shortBadge(p, 18);
    if (lbl) chip = `<span class="pl-tkt${isF ? ' free' : ''}">${escH(lbl)}</span>`;
  } else if (isFood && D.PRICE[s[0]]) {
    const fm = String(D.PRICE[s[0]]).match(/^((?:~|≈)?(?:(?:€|CHF|₺)\s*[\d.,–-]+|[\d.,–-]+\s*(?:₺|TL|TRY)))/i);
    if (fm) chip = `<span class="pl-tkt">${escH(fm[1].trim())}</span>`;
  }
  let pkTag = '';
  if (pki && (pki.paid === 1 || pki.paid === true) && pki.p) {
    pkTag = `<span class="pl-pk">${svgI('pkg', '')}${escH(parkShortPrice(pki.p, 18))}</span>`;
  }
  const host = site ? siteHost(site) : '';
  const sLbl = isFood || (!siteAudit && siteMenu) ? 'Меню' : 'Сайт';
  const siteLnk = site
    ? `<a class="mlk" href="${escAttr(site)}" target="_blank" rel="noopener" title="${escAttr(sLbl)}${host ? ' · ' + escAttr(host) : ''}">${svgI('web', '')}${sLbl}</a>`
    : '';
  return `<div class="pl" data-j="${j}"${bi != null ? ` data-b="${bi}"` : ''}><div class="pic">${svgI(s[3], '')}</div><div class="pl-b"><div class="pl-hd"><h4>${escH(nm(s[0]))}</h4>${chip}</div><p>${shortOf(s)}</p><div class="meta"><span class="d">${escH(s[4])}</span><span class="k">${escH(s[5])}</span>${pkTag}<a class="mlk" href="${escAttr(gm(s))}" target="_blank" rel="noopener">${svgI('pin', '')}Google Maps</a>${siteLnk}</div></div></div>`;
}

function withKinds(rows, i) {
  let pk = null;
  return rows
    .map(r => {
      const k = kindOf(r.s[0], i);
      const lab = k !== pk ? `<div class="kd kd-${k}">${kLabel(k, i)}</div>` : '';
      pk = k;
      return lab + plRow(r.s, r.j, r.bi);
    })
    .join('');
}

function baseList(i) {
  const b = D.B[i];
  const seen = new Set();
  const rows = [];
  b.all.forEach((s, j) => {
    if (seen.has(s[0]) || !ownB(s, i)) return;
    seen.add(s[0]);
    rows.push({ s, j, bi: i, c: chron(s) });
  });
  rows.sort((a, c) => a.c[0] - c.c[0] || a.c[1] - c.c[1]);
  let h = '';
  let d = null;
  let g = [];
  const fl = () => {
    if (!g.length) return;
    const k = D.DKEYS[d];
    let t = 'Без даты';
    if (k) {
      const x = D.B[D.DAYPLAN[k].b].days.find(y => y.d === k);
      t = k + (x ? ' ' + x.wd + ' · ' + x.t : '');
    }
    h += `<div class="grp">${t}</div>` + withKinds(g, i);
    g = [];
  };
  rows.forEach(r => {
    if (r.c[0] !== d) {
      fl();
      d = r.c[0];
    }
    g.push(r);
  });
  fl();
  return h;
}

export function vpRow(v, d, showDay) {
  let chip = '';
  if (v.tkt) {
    const p = String(v.tkt.p || '').trim();
    const isF =
      !!v.tkt.f && (!p || /^бесплатно$/i.test(p) || /^0\s*(?:€|eur|chf|huf|ft|₺|try|tl)?$/i.test(p));
    const lbl = isF ? 'Бесплатно' : shortBadge(p, 18);
    if (lbl) chip = `<span class="pl-tkt${isF ? ' free' : ''}">${escH(lbl)}</span>`;
  }
  const pkObj = vpParkObj(v);
  let pkTag = '';
  if (pkObj && (pkObj.paid === 1 || pkObj.paid === true) && pkObj.p) {
    pkTag = `<span class="pl-pk">${svgI('pkg', '')}${escH(parkShortPrice(pkObj.p, 18))}</span>`;
  }
  const pkLnk =
    v.pku || v.pk
      ? `<a class="mlk" href="${escAttr(vpParkUrl(v))}" target="_blank" rel="noopener">${svgI('car', '')}Парковка</a>`
      : '';
  const vHost = v.site ? siteHost(v.site) : '';
  const siteLnk = v.site
    ? `<a class="mlk" href="${escAttr(v.site)}" target="_blank" rel="noopener" title="${escAttr(v.sitel || 'Официальный сайт')}${vHost ? ' · ' + escAttr(vHost) : ''}">${svgI('web', '')}Сайт</a>`
    : '';
  return `<div class="pl vp-row${v.t === 'opt' ? ' opt' : ''}" data-vp="${v.id}" data-vpd="${escH(d)}"><div class="pic">${svgI('cam', '')}</div><div class="pl-b"><div class="pl-hd"><h4>${escH(v.n)}${showDay ? ` <span class="vp-day">${escH(d)}</span>` : ''}</h4>${chip}</div><p>${escH(v.cam)}</p><div class="meta"><span class="k">${escH(v.det)}</span>${pkTag}${pkLnk}<a class="mlk" href="${escAttr(vpMapUrl(v))}" target="_blank" rel="noopener">${svgI('pin', '')}Google Maps</a>${siteLnk}</div></div></div>`;
}

export function vpSection(dayKeys) {
  const all = [];
  (dayKeys || []).forEach(d => (D.VIEWPOINTS[d] || []).forEach(v => all.push({ v, d })));
  if (!all.length) return '';
  const showDay = (dayKeys || []).length > 1;
  const q = all.filter(x => x.v.t === 'quick');
  const o = all.filter(x => x.v.t === 'opt');
  let out = `<div class="grp vp-grp">Фототочки по дороге (${all.length})</div>`;
  if (q.length) {
    out +=
      `<div class="kd vp-kd">${svgI('cam')}Короткие фототочки по пути · 5–15 мин (${q.length})</div>` +
      q.map(x => vpRow(x.v, x.d, showDay)).join('');
  }
  if (o.length) {
    out +=
      `<div class="kd kd-base vp-kd">${svgI('eye')}Дольше / в запас — по возможности (${o.length})</div>` +
      o.map(x => vpRow(x.v, x.d, showDay)).join('');
  }
  return out;
}

export function renderGuide() {
  document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('on', x.dataset.g === S.GTAB));
  let h = '';
  if (S.GTAB === 'chk') {
    const st = chkState();
    const dn = D.CHECKLIST.filter(x => st[x[0]]).length;
    h =
      `<div class="sd"><div class="ckbar"><span>Отмечайте выполненное (сохраняется на устройстве)</span><b>${dn} / ${D.CHECKLIST.length}</b></div>` +
      D.CHECKLIST.map(
        x =>
          `<label class="ckr${st[x[0]] ? ' dn' : ''}" data-ck="${x[0]}"><input type="checkbox"${st[x[0]] ? ' checked' : ''}><span class="ckb">${svgI('ok', '')}</span><span class="ckt"><span class="ckp">${x[1]}</span><br>${lnk(x[2])}</span></label>`
      ).join('') +
      `</div>`;
  } else if (S.GTAB === 'ref') {
    h = D.GUIDE_SECS.map(
      g =>
        `<div class="sd"><div class="sdh"><div class="sdd">${svgI(g.ic, '')}</div><div class="sdt"><h4>${g.t}</h4></div></div>${g.rows.map(r => `<div class="sr"><b>${r[0]}</b><span>${lnk(r[1])}</span></div>`).join('')}</div>`
    ).join('');
  } else {
    const isEuro = !S.TRIP || S.TRIP.id === 'eurotour';
    const bkSub = isEuro ? '⏳ включая рестораны и виньетки' : '⏳ рестораны и билеты';
    h = `<div class="sd"><div class="sdh"><div class="sdd">${svgI('lnk', '')}</div><div class="sdt"><h4>Все брони и слоты</h4><small>${bkSub}</small></div></div>${D.BK.map(x => `<div class="sr"><b>${x[0]}</b><span>${lnk(x[1])}</span></div>`).join('')}</div>`;
  }
  const sbd = $('#sbody');
  if (sbd) {
    sbd.innerHTML = h;
    sbd.scrollTop = 0;
    animateSheetBody();
  }
}

export async function openGuide(t = 'chk') {
  clearTimeout(_sheetPopTimer);
  _sheetPopTimer = null;
  const seq = ++_sheetSeq;
  const tripSeq = getTripSeq();
  const sheet = $('#sheet');
  S.SGUIDE = true;
  S.GTAB = GTABS.includes(t) ? t : 'chk';
  const cc = document.documentElement.dataset.ctry || (S.TRIP && S.TRIP.cc) || 'fr';
  sheet.dataset.ctry = cc;
  setSheetTabs('guide');
  const gSub = S.TRIP
    ? `${escH(S.TRIP.titleLong || S.TRIP.titleShort)} · ${escH(S.TRIP.dates)}`
    : 'Eurotour · 7 стран · 20.01–08.02.2027';
  $('#shd').innerHTML = `<div class="num">${svgI('chk', '')}</div><div><div class="nm">Подготовка и справочник</div><div class="sub">${gSub}</div></div><button class="x" id="shx" aria-label="Закрыть">${svgI('x', '')}</button>`;
  $('#shx').onclick = closeSheet;
  sheet.classList.add('on');
  document.body.classList.add('sheet-open');
  sheet.setAttribute('aria-hidden', 'false');

  if (!D.guideLoaded) {
    const sbd = $('#sbody');
    if (sbd) sbd.innerHTML = '<div class="grp">Загрузка справочника…</div>';
    try {
      await ensureGuide(S.TRIP);
    } catch (e) {
      if (seq === _sheetSeq && tripSeq === getTripSeq() && sbd) {
        sbd.innerHTML = '<div class="grp">Не удалось загрузить справочник — проверьте сеть</div>';
      }
      return;
    }
    if (seq !== _sheetSeq || tripSeq !== getTripSeq()) return;
  }
  renderGuide();
}

export function renderTab() {
  const b = D.B[S.sb];
  if (!b) return;
  document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('on', x.dataset.t === S.stab));
  let h = '';
  if (S.SDAY) {
    const dd = b.days.find(x => x.d === S.SDAY);
    if (S.stab === 'pl') {
      const seen = new Set();
      const st = stopsOf(S.SDAY).filter(s => s.s && !seen.has(s.n) && seen.add(s.n));
      h =
        (st.length
          ? withKinds(
              st.map(s => ({ s: s.s, j: s.si, bi: s.bi })),
              D.DAYPLAN[S.SDAY].b
            )
          : '<div class="grp">В этот день мест нет</div>') + vpSection([S.SDAY]);
    } else if (S.stab === 'days' && dd) {
      h = sDay(S.sb, dd);
    }
  }
  if (S.SDAY && S.stab !== 'home') {
    // already rendered above
  } else if (S.stab === 'pl') {
    if (S.SLEG === 1) {
      h =
        (b.en.length
          ? b.en
              .map((s, j) => [s, j])
              .sort((x, y) => byC(x[0], y[0]))
              .map(([s, j]) => plRow(s, j))
              .join('')
          : '<div class="grp">Остановок по пути нет</div>') + vpSection([b.days[0].d]);
    } else {
      h += baseList(S.sb) + vpSection(b.days.map(d => d.d));
    }
  } else if (S.stab === 'days') {
    h = b.days.map(d => sDay(S.sb, d)).join('');
  } else {
    const o = b.h || {};
    const io = String(o.io || '').split(' / ');
    const isEuro = !S.TRIP || S.TRIP.id === 'eurotour';
    const taxRow = o.tax
      ? ['tkt', 'Налог', lnk(o.tax)]
      : isEuro
        ? ['tkt', 'Налог', 'City Tax / Kurtaxe €2–6 с чел./ночь (спросите гостевую карту!)']
        : null;
    const bookLbl = o.u
      ? /airbnb/i.test(o.u)
        ? 'Открыть на Airbnb'
        : /booking/i.test(o.u)
          ? 'Искать на Booking'
          : 'Бронирование'
      : '';
    const bookBtn = o.u
      ? `<a class="btn btn-primary" href="${escAttr(o.u)}" target="_blank" rel="noopener">${svgI('lnk')}${bookLbl}</a>`
      : '';
    const mapBtn = o.m
      ? `<a class="btn ${o.u ? 'btn-secondary' : 'btn-primary'}" href="${escAttr(o.m)}" target="_blank" rel="noopener">${svgI('pin')}На карте</a>`
      : '';
    h = `<div class="sd"><div class="sdh"><div class="sdd">${svgI('bed', '')}</div><div class="sdt"><h4>${escH(o.n || b.n)}</h4><small>${escH(o.w || '')}</small></div></div>
      ${[
        ['ci', 'Заселение', b.days && b.days[0] ? `<b>${b.days[0].d}</b>${io[0] ? ' · ' + io[0] : ''}` : ''],
        ['co', 'Выезд', `<b>${coD(S.sb)}</b> · ${io[1] || '—'}`],
        ['car', 'Парковка', lnk(o.p || '')],
        ['idc', 'Статус', lnk(o.o || '')],
        taxRow
      ]
        .filter(r => r && r[2])
        .map(r => `<div class="hrw">${svgI(r[0], '')}<span>${r[1]}</span><div>${r[2]}</div></div>`)
        .join('')}
      ${bookBtn || mapBtn ? `<div class="hl">${bookBtn}${mapBtn}</div>` : ''}
      ${D.HNOTE[S.sb] ? `<div class="sn nt"><b>На что смотреть</b><span>${lnk(D.HNOTE[S.sb])}</span></div>` : ''}</div>`;
  }
  if (S.stab === 'days') h += bkBlock(S.SDAY ? [S.SDAY] : b.days.map(d => d.d));
  if (S.stab === 'days' && !S.SDAY) h += srcLinks(S.sb);

  const sbd = $('#sbody');
  if (sbd) {
    sbd.innerHTML = h;
    sbd.scrollTop = 0;
    const t = $('#sbody .today');
    if (t) sbd.scrollTop = t.offsetTop - 8;
    animateSheetBody();
  }
}

export async function openSheet(i, tab, dk) {
  clearTimeout(_sheetPopTimer);
  _sheetPopTimer = null;
  const seq = ++_sheetSeq;
  const tripSeq = getTripSeq();
  const sheet = $('#sheet');
  S.SGUIDE = false;
  setSheetTabs('base');
  S.sb = i;
  S.stab = tab;
  S.SDAY = dk || null;
  const b = D.B[i];
  if (!b) return;
  const cc = ctB(i);
  setCtry(cc);
  sheet.dataset.ctry = cc;
  if (S.SLEG === 1) S.stab = 'pl';
  $('#tabs').style.display = S.SLEG === 1 ? 'none' : '';
  const homeBtn = $('#tabs [data-t=home]');
  if (homeBtn) homeBtn.style.display = dk ? 'none' : '';
  if (dk && S.stab === 'home') S.stab = 'days';

  const dd = S.SDAY && b.days.find(x => x.d === S.SDAY);
  const legIco = b.leg && b.leg.bus ? 'bus' : b.leg && b.leg.trn ? 'trn' : 'car';
  const legKind = b.leg && b.leg.bus ? 'автобус' : b.leg && b.leg.trn ? 'поезд' : 'перегон';

  $('#shd').innerHTML =
    (S.SLEG === 1
      ? `<div class="num">${svgI(legIco, '')}</div><div><div class="nm">${shortN(D.B[i - 1].n)} → ${shortN(b.n)}</div><div class="sub">${legKind} · ${b.days[0].wd}, ${b.days[0].d} · ${b.leg.t} · ${b.leg.k}</div></div>`
      : dd
        ? `<div class="num">${S.SDAY.split('.')[0]}</div><div><div class="nm">${dd.t}</div><div class="sub">${dd.wd}, ${S.SDAY.split('.')[0]} ${monFull(S.SDAY)} · база ${shortN(b.n)}</div></div>`
        : `<div class="num">${isSingleBase() ? svgI('bed', '') : i + 1}</div><div><div class="nm">${b.n}</div><div class="sub">${b.dt} · ${b.ni} ${nw(b.ni)} · ${b.w}</div></div>`) +
    `<button class="x" id="shx" aria-label="Закрыть">${svgI('x', '')}</button>`;
  $('#shx').onclick = closeSheet;
  sheet.classList.add('on');
  document.body.classList.add('sheet-open');
  sheet.setAttribute('aria-hidden', 'false');

  if (!D.placesExtraLoaded || !D.guideLoaded || !D.viewpointsLoaded) {
    const sbd = $('#sbody');
    if (sbd) sbd.innerHTML = '<div class="grp">Загрузка…</div>';
    const results = await Promise.allSettled([
      ensurePlacesExtra(S.TRIP),
      ensureGuide(S.TRIP),
      ensureViewpoints(S.TRIP)
    ]);
    if (seq !== _sheetSeq || tripSeq !== getTripSeq()) return;
    if (results.every(r => r.status === 'rejected')) {
      showToast('Часть данных не загрузилась — проверьте сеть', 3500);
    }
  }
  renderTab();
}

export function closeSheet() {
  clearTimeout(_sheetPopTimer);
  _sheetPopTimer = null;
  document.body.classList.remove('sheet-open');
  const sheet = $('#sheet');
  S.SGUIDE = false;
  if (!sheet) return;
  sheet.style.transition = '';
  sheet.style.transform = '';
  sheet.classList.remove('on');
  sheet.setAttribute('aria-hidden', 'true');
}

export function initSheetEvents() {
  const sheet = $('#sheet');
  const sbd = $('#sbody');
  const tabs = $('#tabs');
  const guideBtn = $('#guideBtn');

  S.actions.renderTab = renderTab;
  S.actions.closeSheet = closeSheet;
  S.actions.openHome = () => {
    S.SLEG = 0;
    openSheet(0, 'home');
  };

  if (guideBtn) guideBtn.onclick = () => openGuide('chk');

  if (tabs) {
    tabs.onclick = e => {
      const x = e.target.closest('button');
      if (!x) return;
      if (S.SGUIDE && x.dataset.g) {
        S.GTAB = x.dataset.g;
        renderGuide();
      } else if (x.dataset.t) {
        S.stab = x.dataset.t;
        renderTab();
      }
    };
  }

  if (sbd && sheet) {
    let x0;
    let y0;
    let lock;
    sbd.addEventListener(
      'touchstart',
      e => {
        x0 = e.touches[0].clientX;
        y0 = e.touches[0].clientY;
        lock = null;
      },
      { passive: true }
    );
    sbd.addEventListener(
      'touchmove',
      e => {
        if (lock) return;
        const dx = e.touches[0].clientX - x0;
        const dy = e.touches[0].clientY - y0;
        if (Math.abs(dx) > 10 || Math.abs(dy) > 10) lock = Math.abs(dx) > Math.abs(dy) * 1.3 ? 'x' : 'y';
      },
      { passive: true }
    );
    sbd.addEventListener(
      'touchend',
      e => {
        if (lock !== 'x') return;
        const dx = e.changedTouches[0].clientX - x0;
        if (Math.abs(dx) < 50) return;
        if (S.SGUIDE) {
          const k = GTABS.indexOf(S.GTAB) + (dx < 0 ? 1 : -1);
          if (k < 0 || k >= GTABS.length) return;
          S.GTAB = GTABS[k];
          renderGuide();
        } else {
          if (S.SLEG === 1) return;
          const T = S.SDAY ? TABS.slice(0, 2) : TABS;
          const k = T.indexOf(S.stab) + (dx < 0 ? 1 : -1);
          if (k < 0 || k >= T.length) return;
          S.stab = T[k];
          renderTab();
        }
        sbd.animate(
          [
            { transform: `translateX(${dx < 0 ? 40 : -40}px)`, opacity: 0.3 },
            { transform: 'none', opacity: 1 }
          ],
          { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' }
        );
      },
      { passive: true }
    );

    let sy;
    let sx;
    let dyv = 0;
    let drag = 0;
    sheet.addEventListener(
      'touchstart',
      e => {
        if (WIDE()) {
          drag = 0;
          return;
        }
        const t = e.touches[0];
        sy = t.clientY;
        sx = t.clientX;
        dyv = 0;
        const tabsEl = $('#tabs');
        const tabsTop = tabsEl && tabsEl.style.display !== 'none' ? tabsEl.getBoundingClientRect().top : 0;
        const shdEl = $('#shd');
        const headerBottom = tabsTop > 0 ? tabsTop : shdEl ? shdEl.getBoundingClientRect().bottom : 0;
        if (headerBottom > 0 && t.clientY <= headerBottom) {
          drag = 1;
          sheet.style.transition = 'none';
        } else {
          drag = sbd.scrollTop <= 0 ? 2 : 0;
        }
      },
      { passive: true }
    );
    sheet.addEventListener(
      'touchmove',
      e => {
        if (!drag) return;
        const t = e.touches[0];
        const dy = t.clientY - sy;
        const dx = t.clientX - sx;
        if (drag === 2) {
          if ((Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) || dy < -5 || sbd.scrollTop > 0) {
            drag = 0;
            return;
          }
          if (dy > 10) {
            drag = 3;
            sy = t.clientY;
            sheet.style.transition = 'none';
          } else {
            return;
          }
        }
        dyv = Math.max(0, t.clientY - sy);
        sheet.style.transform = `translateY(${dyv}px)`;
        if (drag === 3 && e.cancelable) e.preventDefault();
      },
      { passive: false }
    );
    sheet.addEventListener(
      'touchend',
      () => {
        if (drag !== 1 && drag !== 3) {
          drag = 0;
          return;
        }
        drag = 0;
        sheet.style.transition = '';
        if (dyv > 90) closeSheet();
        else sheet.style.transform = '';
      },
      { passive: true }
    );

    sbd.onclick = e => {
      const ck = e.target.closest('[data-ck]');
      if (ck) {
        if (e.target.closest('a')) return;
        e.preventDefault();
        const id = ck.dataset.ck;
        const on = !ck.classList.contains('dn');
        setChk(id, on);
        ck.classList.toggle('dn', on);
        const ip = ck.querySelector('input');
        if (ip) ip.checked = on;
        const st = chkState();
        const dn = D.CHECKLIST.filter(x => st[x[0]]).length;
        const cb = $('#sbody .ckbar b');
        if (cb) cb.textContent = dn + ' / ' + D.CHECKLIST.length;
        return;
      }
      const cp = e.target.closest('[data-cpy]');
      if (cp) {
        const t = cp.dataset.cpy;
        const ok = () => {
          cp.textContent = 'Скопировано';
          setTimeout(() => {
            cp.textContent = 'Скопировать';
          }, 1800);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(t).then(ok).catch(() => {});
        } else {
          const a = document.createElement('textarea');
          a.value = t;
          document.body.appendChild(a);
          a.select();
          try {
            document.execCommand('copy');
            ok();
          } catch (x) {}
          a.remove();
        }
        return;
      }
      if (e.target.closest('a')) return;
      const vpEl = e.target.closest('[data-vp]');
      if (vpEl) {
        const it = D.VP_MAP[vpEl.dataset.vp];
        if (!it) return;
        closeSheet();
        if (!S.VP_ON) {
          S.VP_ON = true;
          lsSet('eurotour_vp', '1');
          syncVpBtn();
        }
        clearTimeout(_sheetPopTimer);
        _sheetPopTimer = setTimeout(() => {
          _sheetPopTimer = null;
          showPop({ vp: 1, v: it.v, d: it.d, ll: it.v.ll, n: it.v.n });
        }, 120);
        return;
      }
      const r = e.target.closest('.pl,.pc');
      if (!r) return;
      closeSheet();
      const j = +r.dataset.j;
      const pb = r.dataset.b != null ? +r.dataset.b : S.sb;
      clearTimeout(_sheetPopTimer);
      _sheetPopTimer = setTimeout(() => {
        _sheetPopTimer = null;
        showPop(pb, j);
      }, 120);
    };

    wSwipe(sbd, d => {
      if (S.SGUIDE) {
        const k = GTABS.indexOf(S.GTAB) + d;
        if (k < 0 || k >= GTABS.length) return;
        S.GTAB = GTABS[k];
        renderGuide();
      } else {
        if (S.SLEG === 1) return;
        const T = S.SDAY ? TABS.slice(0, 2) : TABS;
        const k = T.indexOf(S.stab) + d;
        if (k < 0 || k >= T.length) return;
        S.stab = T[k];
        renderTab();
      }
      sbd.animate(
        [
          { transform: `translateX(${d > 0 ? 40 : -40}px)`, opacity: 0.3 },
          { transform: 'none', opacity: 1 }
        ],
        { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' }
      );
    });
  }
}
