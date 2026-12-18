// Eurotour · Day strip, overview/base/day/leg cards & card-level navigation

import {
  S,
  $,
  WIDE,
  RM,
  TD0,
  iso,
  dtf,
  isPast,
  escH,
  animateEl,
  setCtry
} from './state.js';
import { svgI } from './icons.js';
import { sunset, rtPts, dayPts } from './geo.js';
import {
  D,
  isSingleBase,
  ctB,
  shortN,
  nw,
  monFull,
  monShort,
  legB,
  stopsOf,
  WALK_DAY_KM,
  WALK_DAY_UP,
  byC,
  ownB
} from './data.js';
import { fmtD, WIc, paintWx } from './weather.js';
import { layout, fly, render, renderDay, renderEndLeg, hidePop } from './map.js';
import { openSheet, openGuide, closeSheet, nowLine, wSwipe } from './ui-sheet.js';
import { elevMarkup, mountElevCharts, cleanupElevCharts, syncElevActiveView } from './elev-chart.js';

const dur = r => {
  const m = Math.max(15, Math.round((r.min || (r.km * 60) / 45) / 15) * 15);
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return h ? `${h} ч${mm ? ' ' + mm + ' мин' : ''}` : `${mm} мин`;
};

const durS = r => {
  const m = Math.max(15, Math.round((r.min || (r.km * 60) / 45) / 15) * 15);
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return h ? `${h}ч${mm ? ' ' + mm : ''}` : `${mm}м`;
};

export const CI = c => S.CARD.findIndex(x => x.c === c);

let _scrollDebounce = null;
let _progScrollUntil = 0;
let _toCardRaf = 0;
let _snapRestoreTimer = null;

export function resetCardsScroll() {
  cancelAnimationFrame(_toCardRaf);
  _toCardRaf = 0;
  clearTimeout(_scrollDebounce);
  clearTimeout(_snapRestoreTimer);
  _snapRestoreTimer = null;
  _progScrollUntil = Date.now() + 260;
  const cards = $('#cards');
  if (!cards) return;
  cards.style.scrollSnapType = '';
  cards.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  cards.scrollTop = 0;
  cards.scrollLeft = 0;
}

function animateCards(dx = 0, baseDelay = 0) {
  const cards = $('#cards');
  if (!cards) return;
  [...cards.children].forEach((c, i) => {
    if (!c.classList.contains('card2')) return;
    if (dx) {
      c.style.setProperty('--dx', dx * 28 + 'px');
      c.style.setProperty('--dy', '0px');
    }
    animateEl(c, baseDelay + Math.min(i, 5) * 35);
  });
}

function dayGrad(k) {
  const parts =
    D.STRIP_GRAD && D.STRIP_GRAD[k] && D.STRIP_GRAD[k].length
      ? D.STRIP_GRAD[k]
      : [[ctB(D.DAYPLAN[k].b), 1]];
  let a = 0;
  return (
    'linear-gradient(90deg,' +
    parts
      .map(([c, f]) => {
        const s = `var(--c-${c}) ${(a * 100).toFixed(2)}% ${((a + f) * 100).toFixed(2)}%`;
        a += f;
        return s;
      })
      .join(',') +
    ')'
  );
}

export function markStrip() {
  document.querySelectorAll('#strip .sg').forEach(sg => {
    let hasSel = false;
    sg.querySelectorAll('.dy').forEach(e => {
      const isSel = e.dataset.d === S.DAY;
      e.classList.toggle('sel', isSel);
      if (isSel) hasSel = true;
    });
    sg.classList.toggle('has-sel', hasSel);
  });
}

export function initStrip() {
  const strip = $('#strip');
  if (!strip) return;
  if (isSingleBase() && D.B.length) {
    const b0 = D.B[0];
    strip.innerHTML = (b0.days || [])
      .map(
        (d, idx) =>
          `<div class="sg${d.d === TD0 ? ' has-now' : ''}" style="--n:1" data-i="${idx + 1}" data-d="${d.d}"><button class="dy${isPast(d.d) ? ' past' : ''}${d.d === TD0 ? ' now' : ''}" data-d="${d.d}" aria-label="${d.d} · ${escH(d.t)}"></button><small>${d.d.split('.')[0]}</small></div>`
      )
      .join('');
  } else {
    strip.innerHTML = D.B.map(
      (b, i) =>
        `<div class="sg${b.days.some(d => d.d === TD0) ? ' has-now' : ''}" style="--n:${b.days.length}" data-i="${i + 1}">${b.days
          .map(
            d =>
              `<button class="dy${isPast(d.d) ? ' past' : ''}${d.d === TD0 ? ' now' : ''}" data-d="${d.d}" aria-label="${d.d} · ${escH(d.t)}"></button>`
          )
          .join('')}<small>${b.days[0].d.split('.')[0]}</small></div>`
    ).join('');
  }

  document.querySelectorAll('#strip .dy').forEach(e => {
    if (D.DAYPLAN[e.dataset.d]) e.style.setProperty('--g', dayGrad(e.dataset.d));
  });

  strip.onclick = e => {
    const s = e.target.closest('.dy');
    if (s) {
      if (S.DAY === s.dataset.d) {
        exitDay(isSingleBase() ? 0 : D.DAYPLAN[S.DAY].b + 1);
      } else {
        selectDay(s.dataset.d);
      }
    }
  };
}

export function elvHtml(k, walk) {
  return elevMarkup(k, !!walk);
}

function dayWxHtml(k, p, b) {
  const f = S.WX && S.WX.b && fmtD(S.WX.b[p.b], iso(k));
  const wic = f ? WIc(f.w) : svgI('thr');
  const tzOff = S.TRIP && Number.isFinite(S.TRIP.tzOffset) ? S.TRIP.tzOffset : 1;
  const ss = sunset(k, b.ll, tzOff);
  const wx = f
    ? `<b class="v">${f.mx}° / ${f.mn}°</b><small>${f.mn <= 1 ? 'гололёд' : 'прогноз'} · закат ${ss}</small>`
    : `<b class="v">${b.w}</b><small>норма · закат ${ss}</small>`;
  const wxd = S.WXERR
    ? `<i class="wxd" title="Нет сети${f ? ' · прогноз от ' + dtf(S.WX.t) : ''}" aria-label="нет сети"></i>`
    : '';
  return `${wic}<span>${wx}</span>${wxd}`;
}

export function dayCard(k, { inline = false, dayNum = 0 } = {}) {
  const p = D.DAYPLAN[k];
  const b = D.B[p.b];
  const d = b.days.find(x => x.d === k);
  const r = D.DAYR[k] || { km: 0 };
  const dd = k.split('.')[0];
  const cnt = stopsOf(k).filter(s => s.s).length;
  const wkm = WALK_DAY_KM(k);
  const wup = WALK_DAY_UP(k);
  const wkmS = wkm >= 0.3 ? wkm.toFixed(1).replace('.', ',') : '';
  const hasBoat = (D.LIFT || []).some(l => l.d === k && l.kind === 'boat');
  const isBoat = p.mode === 'boat';
  const dk = !r.km || p.walk === 1;
  const isBus = p.mode === 'bus';
  const isTrn = p.mode === 'trn' || isBus || isBoat;
  const wmin =
    wkm > 0
      ? Math.max(5, Math.round(((wkm / 4.2) * 60 + (wup > 50 ? (wup / 600) * 60 : 0)) / 5) * 5)
      : 0;
  const wh = Math.floor(wmin / 60);
  const wmm = wmin % 60;
  const wtS = wh ? (wmm ? `${wh} ч ${wmm} мин` : `${wh} ч`) : `${wmm} мин`;
  const upS = wup > 50 ? ` ↑${wup} м` : '';
  const drv = isBoat
    ? `<b class="v">${D.TRN_DAY[k] || (r.km ? r.km + ' км' : 'паром')}</b><small>${wkmS ? `+${wkmS} км${upS} пешком` : 'паром и пешком'}</small>`
    : dk
      ? wkmS
        ? `<b class="v">${wkmS} км</b><small>${wtS}${upS ? ' ·' + upS : hasBoat ? ' · паром' : ' пешком'}</small>`
        : `<b class="v">пешком</b><small>${hasBoat ? 'и паром' : 'и транспорт'}</small>`
      : isTrn
        ? `<b class="v">${D.TRN_DAY[k] || r.km + ' км'}</b><small>${wkmS ? `+${wkmS} км${upS}` : hasBoat ? 'паром / транспорт' : isBus ? 'автобус / такси' : 'поезда / канатки'}</small>`
        : wkmS
          ? `<b class="v">${r.km} км · ${durS(r)}</b><small>+${wkmS} км${upS ? ' ·' + upS : ' пешком'}</small>`
          : `<b class="v">${r.km} км</b><small>${dur(r)}</small>`;

  const ix0 = S.SEQ.findIndex(x => x.d === k);
  const last = ix0 === S.SEQ.length - 1;
  const drvIco = isBoat ? 'boat' : dk ? (hasBoat && !wkmS ? 'boat' : 'wlk') : isBus ? 'bus' : isTrn ? 'trn' : 'car';

  const isEuroLast = (!S.TRIP || S.TRIP.id === 'eurotour') && k === '8.02';
  const isSingleFirst = inline && ix0 === 0;
  const isSingleLast = inline && last;
  const ov = S.TRIP && S.TRIP.overview;
  const subTail = isEuroLast
    ? 'вылет из Будапешта (BUD)'
    : isSingleLast && ov && ov.outSub
      ? 'вылет · ' + escH(ov.outSub)
      : isSingleFirst && ov && ov.inSub
        ? 'прилёт · ' + escH(ov.inSub)
        : 'ночь: ' + shortN(b.n);

  const elvBlock = inline ? (D.ELEV && D.ELEV[k] ? elvHtml(k, p.walk === 1) : '') : elvHtml(k, p.walk === 1);
  const headRight = inline
    ? `<div class="nts"><strong>${dayNum || ix0 + 1}</strong>день</div>`
    : `<button class="x" data-xday aria-label="К базе">${svgI('x', '')}</button>`;
  const navBtns = inline
    ? ''
    : `${ix0 > 0 ? `<button class="btn btn-secondary btn-icon" data-seq="${ix0 - 1}" aria-label="Назад"${last ? ' style="flex:0 0 80px;border-radius:999px"' : ''}>${svgI('cl')}</button>` : ''}${last ? '' : `<button class="btn btn-secondary btn-icon" data-seq="${ix0 + 1}" aria-label="Дальше"${ix0 === 0 ? ' style="flex:0 0 80px;border-radius:999px"' : ''}>${svgI('cr')}</button>`}`;

  return `<article class="card2" data-ctry="${ctB(p.b)}"${inline ? ` data-daycard="${k}"` : ''}><div class="chd"><div class="num numc" style="--cc:var(--c-${ctB(p.b)})">${dd}</div><div><div class="nm one">${d.t}</div><div class="sub one">${d.wd}, ${dd} <i class="mf">${monFull(k)}</i><i class="ms">${monShort(k)}</i> · ${subTail}</div></div>${headRight}</div>
<div class="row dr2"><div>${svgI(drvIco)}<span>${drv}</span></div><div data-wxday="${k}">${dayWxHtml(k, p, b)}</div></div>${k === TD0 && nowLine(k) ? `<div class="nowl" data-k="${k}">${nowLine(k)}</div>` : ''}${elvBlock}
<div class="acts"><button class="btn btn-primary" data-dsh="${k}" data-t="pl">Места <span>${cnt}</span></button><button class="btn btn-secondary" data-dsh="${k}" data-t="days"><i class="ll">Расписание</i><i class="sl">План</i></button>${navBtns}</div></article>`;
}

function toB(i) {
  const b = legB(i);
  const tr = !!(b.leg.trn || b.leg.bus);
  const dst = i === D.B.length ? D.AIR_OUT : b.ll;
  const d0 = b.days && b.days[0] && b.days[0].d;
  const dpS = d0 && D.DAYPLAN[d0] ? D.DAYPLAN[d0].s : [];
  const wp = tr
    ? ''
    : [
        ...new Set(
          [...b.en]
            .sort(byC)
            .filter(s => D.PARK[s[0]] || !dpS.includes('~' + s[0]))
            .map(s => {
              const p = D.PARK[s[0]];
              return (p ? p[0] : s[1]) + ',' + (p ? p[1] : s[2]);
            })
        )
      ].join('|');
  const u =
    'https://www.google.com/maps/dir/?api=1&travelmode=' +
    (tr ? 'transit' : 'driving') +
    '&destination=' +
    dst.join(',') +
    (wp ? '&waypoints=' + encodeURIComponent(wp) : '');
  return `<a class="btn btn-secondary" style="text-decoration:none" href="${u}" target="_blank" rel="noopener">В путь<span>→</span></a>`;
}

const goU = b =>
  'https://www.google.com/maps/dir/?api=1&travelmode=' +
  (b.leg.trn || b.leg.bus ? 'transit' : 'driving') +
  '&destination=' +
  b.ll.join(',');

export function legCard(i) {
  const b = legB(i);
  const d = b.days[0];
  const bus = !!b.leg.bus;
  const tr = !!b.leg.trn;
  const modeLabel = bus ? 'автобус' : tr ? 'поезд' : 'перегон';
  const modeIcon = bus ? 'bus' : tr ? 'trn' : 'car';
  return `<article class="card2 leg" data-ctry="${ctB(Math.min(i, D.B.length - 1))}"><div class="chd" style="grid-template-columns:1fr auto"><div><div class="nm">${shortN(D.B[i - 1].n)} → ${shortN(b.n)}</div><div class="sub">${modeLabel} · ${d.wd}, ${d.d}</div></div><button class="x" data-xleg aria-label="К базе">${svgI('x', '')}</button></div>
<div class="row"><div>${svgI(modeIcon)}<span><b>${b.leg.t} · ${b.leg.k}</b><small>${b.leg.v}</small></span></div></div>${elvHtml(i === D.B.length ? '8.02' : 'L' + i)}
<div class="acts">${b.en.length ? `<button class="btn btn-primary" data-sh="${i}" data-t="pl" data-leg="1">Места по пути <span>${b.en.length}</span></button>` : `<span style="flex:1;align-self:center;font-size:12px;color:var(--color-neutral-500)">Прямой переезд</span>`}${toB(i)}</div></article>`;
}

function singleBaseOverviewBounds() {
  const b0 = D.B[0];
  if (!b0) return L.latLngBounds(D.routeAll);
  const nonPln = b0.all.filter(s => s[3] !== 'pln').map(s => [s[1], s[2]]);
  const lls = [
    b0.ll,
    ...(nonPln.length ? nonPln : b0.all.map(s => [s[1], s[2]])),
    ...(D.LIFT || []).flatMap(l => l.c),
    ...(D.WALK || []).flatMap(w => w.c)
  ].filter(Boolean);
  return L.latLngBounds(lls.length ? lls : D.routeAll.length ? D.routeAll : [b0.ll]);
}

export function selectDay(k, anim = true, { skipScroll = false } = {}) {
  if (!D.DAYPLAN[k]) return;
  S.lastDay = k;
  S.FLY_ANIM = anim;
  S.DAY = k;
  S.LEGM = null;
  S.LEG = false;
  const single = isSingleBase();
  const cardIdx = single ? D.DKEYS.indexOf(k) + 1 : D.DAYPLAN[k].b + 1;
  S.cur = cardIdx;
  setCtry(ctB(D.DAYPLAN[k].b));
  hidePop();
  closeSheet();
  if (single) {
    document.querySelectorAll('.sg').forEach(e => e.classList.toggle('on', e.dataset.d === k));
  } else {
    document.querySelectorAll('.sg').forEach((e, j) => e.classList.toggle('on', j === S.cur - 1));
  }
  markStrip();
  const cards = $('#cards');
  if (single) {
    [...cards.children].forEach((c, j) => c.classList.toggle('cur', !!S.CARD[j] && S.CARD[j].d === k));
    syncElevActiveView(k);
  } else {
    cleanupElevCharts(cards);
    cards.innerHTML = dayCard(k);
    cards.scrollLeft = 0;
    mountElevCharts(cards);
  }
  renderDay(anim);
  const st = stopsOf(k);
  const r = D.DAYR[k];
  const lf = D.LIFT.filter(l => l.d === k);
  const wk = D.WALK.filter(w => w.d === k);
  const xf = D.XFER[k] || [];
  const lls = [
    ...st.map(s => s.ll),
    ...dayPts(r),
    ...lf.flatMap(l => l.c),
    ...wk.flatMap(w => w.c),
    ...xf.map(x => x.ll)
  ];
  fly(L.latLngBounds(lls), 15, anim);
  if (single && !skipScroll) toCard(cardIdx, anim);
}

export function exitDay(i = 0, anim = true) {
  S.DAY = null;
  S.lastDay = null;
  markStrip();
  const cards = $('#cards');
  if (isSingleBase()) {
    syncElevActiveView(null);
    focus(0, anim, false);
    toCard(0, anim);
    return;
  }
  cleanupElevCharts(cards);
  cards.innerHTML = S.ch;
  paintWx();
  toCard(cards.children[CI(i)]);
  focus(i, true, false);
}

export function openLeg(i, anim = true, fromDay = true) {
  if (isSingleBase() || !legB(i) || i < 1) return;
  S.DAY = null;
  S.lastDay = null;
  markStrip();
  S.LEGM = i;
  S.LEGD = !!fromDay;
  const cards = $('#cards');
  if (i === D.B.length) {
    S.FLY_ANIM = anim;
    S.cur = i;
    S.LEG = false;
    setCtry(ctB(D.B.length - 1));
    hidePop();
    closeSheet();
    document.querySelectorAll('.sg').forEach((e, j) => e.classList.toggle('on', j === D.B.length - 1));
    cleanupElevCharts(cards);
    cards.innerHTML = legCard(i);
    cards.scrollLeft = 0;
    mountElevCharts(cards);
    renderEndLeg(anim);
    return;
  }
  hidePop();
  closeSheet();
  cleanupElevCharts(cards);
  cards.innerHTML = legCard(i);
  cards.scrollLeft = 0;
  mountElevCharts(cards);
  focus(i + 1, anim, true);
}

export function exitLeg(c) {
  S.LEGM = null;
  const cards = $('#cards');
  cleanupElevCharts(cards);
  cards.innerHTML = S.ch;
  paintWx();
  toCard(cards.children[CI(c)]);
  focus(c, true, false);
}

export function focus(i, anim = true, leg = false) {
  if (isSingleBase() && i > 0) {
    const x = S.CARD[CI(i)];
    if (x && x.d) {
      selectDay(x.d, anim);
      return;
    }
  }
  S.FLY_ANIM = anim;
  S.cur = i;
  S.LEG = !!leg && i > 1;
  if (isSingleBase()) {
    S.DAY = null;
    markStrip();
    syncElevActiveView(null);
  }
  setCtry(i > 0 ? ctB(Math.min(i - 1, Math.max(0, D.B.length - 1))) : (S.TRIP && S.TRIP.cc) || ctB(0) || 'fr');
  hidePop();
  document.querySelectorAll('.sg').forEach((e, j) => e.classList.toggle('on', i === 0 || j === i - 1));
  const cards = $('#cards');
  [...cards.children].forEach((c, j) =>
    c.classList.toggle('cur', (!S.DAY || isSingleBase()) && !S.LEGM && !!S.CARD[j] && S.CARD[j].c === i)
  );
  render(anim);
  if (isSingleBase()) {
    fly(singleBaseOverviewBounds(), 14, anim);
    return;
  }
  const bb = D.B[i - 1];
  const lls =
    i === 0
      ? D.routeAll
      : S.LEG
        ? [...rtPts(bb.route), ...bb.en.map(s => [s[1], s[2]])]
        : [
            bb.ll,
            ...(i === 1 ? bb.all : bb.all.filter((s, j) => j >= bb.en.length)).map(s => [s[1], s[2]])
          ];
  fly(L.latLngBounds(lls), 14, anim);
}

export function toCard(c, sm) {
  const cards = $('#cards');
  if (!cards) return;
  const el = typeof c === 'number' ? cards.children[CI(c)] : c;
  if (!el) return;
  cancelAnimationFrame(_toCardRaf);
  _toCardRaf = 0;
  clearTimeout(_scrollDebounce);
  clearTimeout(_snapRestoreTimer);
  _snapRestoreTimer = null;
  const useSmooth = !!sm && !RM();
  _progScrollUntil = Date.now() + (useSmooth ? 850 : 250);
  if (WIDE()) {
    const padTop = parseFloat(getComputedStyle(cards).paddingTop) || 32;
    const targetTop = el === cards.firstElementChild ? 0 : Math.max(0, Math.round(el.offsetTop - padTop));
    cards.scrollTo({ top: targetTop, behavior: useSmooth ? 'smooth' : 'auto' });
    return;
  }
  const runMobileScroll = () => {
    _toCardRaf = 0;
    if (!el.isConnected) return;
    const targetLeft = Math.max(0, Math.round(el.offsetLeft - (cards.clientWidth - el.offsetWidth) / 2));
    cards.style.scrollSnapType = 'none';
    if (!useSmooth) {
      cards.scrollLeft = targetLeft;
      _snapRestoreTimer = setTimeout(() => {
        _snapRestoreTimer = null;
        cards.style.scrollSnapType = '';
      }, 60);
      return;
    }
    cards.scrollTo({ left: targetLeft, behavior: 'smooth' });
    _snapRestoreTimer = setTimeout(() => {
      _snapRestoreTimer = null;
      cards.style.scrollSnapType = '';
    }, 540);
  };
  _toCardRaf = requestAnimationFrame(runMobileScroll);
}

export function goCard(i, leg = false) {
  if (isSingleBase()) {
    if (i === 0) {
      exitDay(0, true);
      return;
    }
    const x = S.CARD[CI(i)];
    if (x && x.d) {
      selectDay(x.d, true);
      return;
    }
    exitDay(0, true);
    return;
  }
  leg = !!leg && i > 1;
  if (leg) {
    openLeg(i - 1);
    return;
  }
  if (S.DAY) {
    exitDay(i);
    return;
  }
  if (S.LEGM) {
    exitLeg(i);
    return;
  }
  if (i !== S.cur || S.LEG) focus(i, true, false);
  toCard(i, true);
}

export function seqPos() {
  return S.DAY ? S.SEQ.findIndex(x => x.d === S.DAY) : S.SEQ.findIndex(x => x.l === S.LEGM);
}

export function goSeq(n) {
  const x = S.SEQ[n];
  if (!x) return false;
  x.d ? selectDay(x.d) : openLeg(x.l, true, true);
  return true;
}

export function stepSeq(d) {
  return S.DAY ? goSeq(seqPos() + d) : false;
}

function countryWeights(countries) {
  const weights = {};
  const sg = D.STRIP_GRAD || {};
  const sgKeys = Object.keys(sg);
  if (sgKeys.length) {
    sgKeys.forEach(dk => {
      (sg[dk] || []).forEach(([c, f]) => {
        if (c && Number.isFinite(f)) weights[c] = (weights[c] || 0) + f;
      });
    });
  } else {
    (D.B || []).forEach((b, i) => {
      const c = ctB(i);
      weights[c] = (weights[c] || 0) + (Number(b.ni) || 1);
    });
  }
  return countries.map(c => ({
    cc: c,
    w: Math.max(0.85, Number(weights[c]) || 0)
  }));
}

function fmtOvIoCell(title, dateStr, subStr) {
  const dm = String(dateStr || '').match(/(\d{1,2})\.(0[1-9]|1[0-2])/);
  const niceDate = dm ? `${parseInt(dm[1], 10)} ${monShort(dm[0])}` : String(dateStr || '').trim();
  const k = niceDate ? `${title} · ${niceDate}` : String(title || '').trim();
  const parts = String(subStr || '')
    .split(' · ')
    .map(x => x.trim())
    .filter(Boolean);
  let v = parts[0] || '';
  let s = parts.slice(1).join(' · ');
  if (/^[A-Z]{2}\s*\d+/.test(v) && s) {
    const fl = v;
    const apTime = s.match(/^([A-Z]{3})\s+(\d\d:\d\d)(?:\s*→\s*([A-Z]{3}))?$/);
    if (apTime) {
      v = apTime[3] ? `${apTime[1]} → ${apTime[3]}` : apTime[1] === 'IST' ? 'Стамбул IST' : apTime[1];
      s = `${fl} · ${apTime[2]}`;
    }
  } else {
    v = v.replace(/\s+T\d\b/, '').trim();
    const fltM = s.match(/^([A-Z]{2}\s*\d+)\s+(\d\d:\d\d)$/);
    if (fltM) s = `${fltM[1]} · ${fltM[2]}`;
  }
  return { k, v: v || k, s };
}

export function buildOverviewCards() {
  const single = isSingleBase();
  S.SEQ = D.DKEYS.map(k => ({ d: k }));
  S.CARD = [{ c: 0, l: false, d: null }];
  if (single) {
    D.DKEYS.forEach((k, idx) => S.CARD.push({ c: idx + 1, l: false, d: k }));
  } else {
    D.B.forEach((_, i) => S.CARD.push({ c: i + 1, l: false, d: null }));
  }

  const trip = S.TRIP || {};
  const ov = trip.overview || {
    title: 'EuroTour',
    countries: ['fr', 'de', 'ch', 'li', 'at', 'it', 'hu'],
    statsSub: '8 баз · авто 11 дней + 3 поезда',
    nights: 19,
    inTitle: 'Прилёт',
    inDate: 'ср 20.01',
    inSub: 'Париж CDG T1 · TK 1825 14:30',
    outTitle: 'Вылет',
    outDate: 'пн 8.02',
    outSub: 'Будапешт BUD · 20-й день визы'
  };
  const tripCc = trip.cc || ctB(0) || 'fr';
  const countries = Array.isArray(ov.countries) && ov.countries.length ? ov.countries : [tripCc];
  const ctryBarHtml =
    countries.length > 1
      ? `<div class="ov-ctry" aria-label="Страны маршрута">${countryWeights(countries)
          .map(
            ({ cc, w }) =>
              `<div class="ov-cseg" style="flex:${w.toFixed(2)} 1 0"><span class="ov-cbar" style="background:var(--c-${cc})"></span><span class="ov-clbl">${cc.toUpperCase()}</span></div>`
          )
          .join('')}</div>`
      : '';
  const statsMain = ov.statsMain || `≈${D.TOT_KM_S} км`;
  const ovSubLine = ov.statsSub ? `${statsMain} · ${ov.statsSub}` : statsMain;
  const nightsNum = Number(ov.nights) || 0;
  const b0 = D.B[0];
  const ovBottomBar = single
    ? b0
      ? `<button class="lgb ov-go" data-sh="0" data-t="home"><span class="ov-go-m">${svgI('bed')}<span>${escH((b0.h && b0.h.n) || shortN(b0.n))}</span></span><span class="ov-go-r"><em>Жильё · ${b0.ni} ${nw(b0.ni)}</em>${svgI('cr')}</span></button>`
      : ''
    : b0
      ? `<a class="lgb ov-go" href="${goU(b0)}" target="_blank" rel="noopener"><span class="ov-go-m">${svgI('trn')}<span>Париж (RER B + M11)</span></span><span class="ov-go-r"><em>${escH(b0.leg.t)} · ${escH(b0.leg.k)}</em>${svgI('cr')}</span></a>`
      : '';

  const inCell = fmtOvIoCell(ov.inTitle, ov.inDate, ov.inSub);
  const outCell = fmtOvIoCell(ov.outTitle, ov.outDate, ov.outSub);
  let ch = `<article class="card2 ov ov-card" data-ctry="${tripCc}"><div class="ov-hd"><div><div class="nm">${escH(ov.title)}</div><div class="ov-sub">${escH(ovSubLine)}</div></div><div class="nts"><strong>${escH(ov.nights)}</strong>${nw(nightsNum)}</div></div>${ctryBarHtml}
<div class="ov-io"><div><span class="ov-io-k">${escH(inCell.k)}</span><b class="ov-io-v">${escH(inCell.v)}</b>${inCell.s ? `<span class="ov-io-s">${escH(inCell.s)}</span>` : ''}</div><div><span class="ov-io-k">${escH(outCell.k)}</span><b class="ov-io-v">${escH(outCell.v)}</b>${outCell.s ? `<span class="ov-io-s">${escH(outCell.s)}</span>` : ''}</div></div>
<div class="acts ov-acts"><button class="btn btn-primary" data-guide="chk">Чеклист и справочник</button><button class="btn btn-secondary" data-guide="bk">Брони</button></div>
${ovBottomBar}</article>`;

  if (single) {
    D.DKEYS.forEach((k, idx) => {
      ch += dayCard(k, { inline: true, dayNum: idx + 1 });
    });
  } else {
    D.B.forEach((b, i) => {
      const nx = legB(i + 1);
      const nxIco = nx.leg.bus ? 'bus' : nx.leg.trn ? 'trn' : 'car';
      const leg = b.leg || {};
      const arrIco = leg.k ? (leg.bus ? 'bus' : leg.trn ? 'trn' : 'car') : 'bed';
      const arrTop = leg.k || `${b.ni} ${nw(b.ni)}`;
      const arrSub = leg.k ? (leg.f ? `${leg.t} · из ${leg.f}` : leg.t || '') : shortN((b.h && b.h.n) || b.n);
      const ownCnt = new Set(b.all.filter(s => ownB(s, i)).map(s => s[0])).size;
      ch += `<article class="card2 base-card" data-ctry="${ctB(i)}"><div class="chd"><div class="num numc" style="--cc:var(--c-${ctB(i)})">${i + 1}</div><div><div class="nm">${escH(b.n)}</div><div class="sub">${escH(b.c)} · ${escH(b.dt)}</div></div><div class="nts"><strong>${b.ni}</strong>${nw(b.ni)}</div></div>
<div class="row dr2"><div>${svgI(arrIco)}<span><b class="v">${escH(arrTop)}</b><small>${escH(arrSub)}</small></span></div><div>${svgI('thr')}<span id="wx${i}"><b class="v">${escH(b.w)}</b><small>${escH(b.wn)}</small></span></div></div>
<div class="dts dchips">${b.days.map(d => `<button class="dtc dc${d.d === TD0 ? ' now' : ''}" data-day="${d.d}" aria-label="${escH(d.d)} · ${escH(d.t)} — на карте">${d.d.split('.')[0]}<small>${d.wd}</small></button>`).join('')}</div>
<div class="acts"><button class="btn btn-primary" data-sh="${i}" data-t="pl">Места <span>${ownCnt}</span></button><button class="btn btn-secondary" data-sh="${i}" data-t="days"><i class="ll">Расписание</i><i class="sl">План</i></button><button class="btn btn-secondary btn-icon" data-sh="${i}" data-t="home" aria-label="Жильё">${svgI('bed')}</button></div>
<button class="lgb ov-go" data-lg="${i + 1}"><span class="ov-go-m">${svgI(nxIco)}<span>${escH(shortN(nx.n))}</span></span><span class="ov-go-r"><em>${escH(nx.leg.t)} · ${escH(nx.leg.k)}</em>${svgI('cr')}</span></button></article>`;
    });
  }

  S.ch = ch;
  const cards = $('#cards');
  if (cards) {
    cleanupElevCharts();
    cards.innerHTML = ch;
    mountElevCharts(cards);
    resetCardsScroll();
  }
}

let _cardsInited = false;

export function initCards() {
  buildOverviewCards();

  S.actions.openLeg = openLeg;
  S.actions.goCard = goCard;
  S.actions.selectDay = selectDay;
  S.actions.exitDay = exitDay;
  S.actions.exitLeg = exitLeg;
  S.actions.focus = focus;
  S.actions.toCard = toCard;
  S.actions.refreshDayCard = () => {
    const cards = $('#cards');
    if (!cards) return;
    if (isSingleBase()) {
      cards.querySelectorAll('[data-wxday]').forEach(el => {
        const k = el.dataset.wxday;
        const p = D.DAYPLAN[k];
        const b = p && D.B[p.b];
        if (p && b) el.innerHTML = dayWxHtml(k, p, b);
      });
      return;
    }
    if (S.DAY) {
      cleanupElevCharts(cards);
      cards.innerHTML = dayCard(S.DAY);
      mountElevCharts(cards);
      layout();
    }
  };

  if (_cardsInited) return;
  _cardsInited = true;

  const cards = $('#cards');
  if (!cards) return;

  cards.addEventListener(
    'scroll',
    () => {
      if ((!isSingleBase() && (S.DAY || S.LEGM)) || WIDE() || Date.now() < _progScrollUntil) return;
      clearTimeout(_scrollDebounce);
      _scrollDebounce = setTimeout(() => {
        if ((!isSingleBase() && (S.DAY || S.LEGM)) || WIDE() || Date.now() < _progScrollUntil) return;
        const mid = cards.scrollLeft + cards.clientWidth / 2;
        let best = 0;
        let bd = 1e9;
        [...cards.children].forEach((c, j) => {
          const d = Math.abs(c.offsetLeft + c.offsetWidth / 2 - mid);
          if (d < bd) {
            bd = d;
            best = j;
          }
        });
        const x = S.CARD[best];
        if (!x) return;
        if (isSingleBase()) {
          if (x.d) {
            if (S.DAY !== x.d) selectDay(x.d, true, { skipScroll: true });
          } else if (S.DAY !== null || S.cur !== 0) {
            focus(0, true, false);
          }
        } else if (x.c !== S.cur || x.l !== S.LEG) {
          focus(x.c, true, x.l);
        }
      }, 90);
    },
    { passive: true }
  );

  cards.onclick = e => {
    if (e.target.closest('.elv')) return;
    if (WIDE() && (isSingleBase() || (!S.DAY && !S.LEGM))) {
      const a = e.target.closest('.card2');
      const x = a && S.CARD[[...cards.children].indexOf(a)];
      if (x && !e.target.closest('[data-go],[data-lg],[data-day],[data-dsh],[data-sh],[data-guide],.elv,a')) {
        if (isSingleBase()) {
          if (x.d) {
            if (S.DAY !== x.d) selectDay(x.d, true);
          } else if (S.DAY !== null || S.cur !== 0) {
            exitDay(0, true);
          }
        } else if (x.c !== S.cur) {
          focus(x.c, true, false);
        }
      }
    }
    const g = e.target.closest('[data-go]');
    if (g) {
      const x = S.CARD[+g.dataset.go];
      goCard(x.c, x.l);
      return;
    }
    const dy = e.target.closest('[data-day]');
    if (dy) {
      if (dy.dataset.day) selectDay(dy.dataset.day);
      return;
    }
    if (e.target.closest('[data-xday]')) {
      exitDay(isSingleBase() ? 0 : D.DAYPLAN[S.DAY].b + 1);
      return;
    }
    const sq = e.target.closest('[data-seq]');
    if (sq) {
      goSeq(+sq.dataset.seq);
      return;
    }
    const lg = e.target.closest('[data-lg]');
    if (lg) {
      openLeg(+lg.dataset.lg);
      return;
    }
    const gb = e.target.closest('[data-gob]');
    if (gb) {
      exitLeg(+gb.dataset.gob);
      return;
    }
    if (e.target.closest('[data-xleg]')) {
      exitLeg(S.LEGM);
      return;
    }
    const ds = e.target.closest('[data-dsh]');
    if (ds) {
      const k = ds.dataset.dsh;
      S.SLEG = 0;
      openSheet(D.DAYPLAN[k].b, ds.dataset.t, k);
      return;
    }
    const gd = e.target.closest('[data-guide]');
    if (gd) {
      openGuide(gd.dataset.guide);
      return;
    }
    const s = e.target.closest('[data-sh]');
    if (s) {
      S.SLEG = s.dataset.leg ? 1 : +s.dataset.sh > 0 ? 2 : 0;
      openSheet(+s.dataset.sh, s.dataset.t);
    }
  };

  let x0;
  let y0;
  let touchInElv = false;
  cards.addEventListener(
    'touchstart',
    e => {
      touchInElv = !!(e.target && e.target.closest && e.target.closest('.elv'));
      if (_snapRestoreTimer) {
        clearTimeout(_snapRestoreTimer);
        _snapRestoreTimer = null;
        cards.style.scrollSnapType = '';
      }
      x0 = e.touches[0].clientX;
      y0 = e.touches[0].clientY;
    },
    { passive: true }
  );
  cards.addEventListener(
    'touchend',
    e => {
      if (touchInElv || !S.DAY || isSingleBase()) return;
      const dx = e.changedTouches[0].clientX - x0;
      const dy = e.changedTouches[0].clientY - y0;
      if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
      if (stepSeq(dx < 0 ? 1 : -1) && cards.firstElementChild) {
        cards.firstElementChild.animate(
          [
            { transform: `translateX(${dx < 0 ? 40 : -40}px)`, opacity: 0.4 },
            { transform: 'none', opacity: 1 }
          ],
          { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' }
        );
      }
    },
    { passive: true }
  );

  wSwipe(cards, d => {
    if (isSingleBase()) {
      if (!WIDE()) {
        const curIdx = S.DAY ? S.CARD.findIndex(x => x.d === S.DAY) : 0;
        const j = Math.max(0, Math.min(S.CARD.length - 1, curIdx + d));
        if (j !== curIdx) goCard(S.CARD[j].c);
      }
      return;
    }
    if (S.DAY) {
      if (stepSeq(d) && cards.firstElementChild) {
        cards.firstElementChild.animate(
          [
            { transform: `translateX(${d > 0 ? 40 : -40}px)`, opacity: 0.4 },
            { transform: 'none', opacity: 1 }
          ],
          { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' }
        );
      }
    } else if (S.LEGM) {
      const n = S.LEGM + d;
      if (n >= 1 && n <= D.B.length) openLeg(n);
    } else if (!WIDE()) {
      const j = Math.max(0, Math.min(S.CARD.length - 1, CI(S.cur) + d));
      goCard(S.CARD[j].c);
    }
  });

  setInterval(() => {
    document.querySelectorAll('.nowl').forEach(e => {
      e.innerHTML = nowLine(e.dataset.k);
    });
  }, 60000);
}
