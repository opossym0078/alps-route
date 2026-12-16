// Eurotour · Day strip, overview/base/day/leg cards & card-level navigation

import {
  S,
  $,
  WIDE,
  TD0,
  iso,
  dtf,
  isPast,
  animateEl,
  setCtry
} from './state.js';
import { svgI } from './icons.js';
import { sunset, rtPts, dayPts } from './geo.js';
import {
  D,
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
import { updOff, offToggle } from './offline.js';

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
  document.querySelectorAll('.dy').forEach(e => e.classList.toggle('sel', e.dataset.d === S.DAY));
}

export function initStrip() {
  const strip = $('#strip');
  if (!strip) return;
  strip.innerHTML = D.B.map(
    (b, i) =>
      `<div class="sg" style="--n:${b.days.length}" data-i="${i + 1}">${b.days
        .map(
          d =>
            `<button class="dy${isPast(d.d) ? ' past' : ''}${d.d === TD0 ? ' now' : ''}" data-d="${d.d}" aria-label="${d.d} · ${d.t}"></button>`
        )
        .join('')}<small>${b.days[0].d.split('.')[0]}</small></div>`
  ).join('');

  document.querySelectorAll('#strip .dy').forEach(e => {
    if (D.DAYPLAN[e.dataset.d]) e.style.setProperty('--g', dayGrad(e.dataset.d));
  });

  strip.onclick = e => {
    const s = e.target.closest('.dy');
    if (s) {
      S.DAY === s.dataset.d ? exitDay(D.DAYPLAN[S.DAY].b + 1) : selectDay(s.dataset.d);
    }
  };
}

export function elvHtml(k, walk) {
  const E = D.ELEV && D.ELEV[k];
  const lg = k[0] === 'L';
  const W = 300;
  const Hh = 40;
  const fl = walk ? 'Пешком по городу' : lg ? 'Равнинный перегон' : 'Равнинный день';
  const wrap = (d, lab, cap) =>
    `<div class="elv"><div class="elc"><svg viewBox="0 0 ${W} ${Hh}" preserveAspectRatio="none" aria-hidden="true"><path d="${d}L${W} ${Hh}L0 ${Hh}Z" style="fill:var(--elv-f)"></path><path d="${d}" style="fill:none;stroke:var(--color-accent-500);stroke-width:1.6;stroke-linejoin:round" vector-effect="non-scaling-stroke"></path></svg>${lab}</div><div class="et">${cap}</div></div>`;
  if (!E) return wrap(`M0 ${Hh * 0.7}L${W} ${Hh * 0.7}`, '', `<span>${fl}</span>`);
  const h = E.h;
  const n = h.length;
  const mx = Math.max(...h);
  const mn = Math.min(...h);
  const dh = mx - mn;
  const x = i => ((i / (n - 1)) * W).toFixed(1);
  let d = '';
  if (walk || dh < 85) {
    const av = h.reduce((a, v) => a + v, 0) / n;
    for (let i = 0; i < n; i++) {
      d += (i ? 'L' : 'M') + x(i) + ' ' + (Hh * 0.7 - ((h[i] - av) / 600) * Hh).toFixed(1);
    }
    return wrap(d, '', `<span>${fl} · перепад ${dh} м</span>`);
  }
  const y = v => Hh - 2 - ((v - mn) / (dh || 1)) * (Hh - 6);
  for (let i = 0; i < n; i++) d += (i ? 'L' : 'M') + x(i) + ' ' + y(h[i]).toFixed(1);
  const xp = ((E.mx[0] / (n - 1)) * 100).toFixed(1);
  const yp = ((y(mx) / Hh) * 100).toFixed(1);
  return wrap(
    d,
    `<i style="left:${xp}%;top:${yp}%"></i>`,
    `<span>мин ${mn} м</span><span>набор ${E.up} м</span><span>макс ${mx} м</span>`
  );
}

export function dayCard(k) {
  const p = D.DAYPLAN[k];
  const b = D.B[p.b];
  const d = b.days.find(x => x.d === k);
  const r = D.DAYR[k] || { km: 0 };
  const dd = k.split('.')[0];
  const cnt = stopsOf(k).filter(s => s.s).length;
  const wkm = WALK_DAY_KM(k);
  const wup = WALK_DAY_UP(k);
  const wkmS = wkm >= 0.3 ? wkm.toFixed(1).replace('.', ',') : '';
  const dk = !r.km || p.walk === 1;
  const isBus = p.mode === 'bus';
  const isTrn = p.mode === 'trn' || isBus;
  const wmin =
    wkm > 0
      ? Math.max(5, Math.round(((wkm / 4.2) * 60 + (wup > 50 ? (wup / 600) * 60 : 0)) / 5) * 5)
      : 0;
  const wh = Math.floor(wmin / 60);
  const wmm = wmin % 60;
  const wtS = wh ? (wmm ? `${wh} ч ${wmm} мин` : `${wh} ч`) : `${wmm} мин`;
  const upS = wup > 50 ? ` ↑${wup} м` : '';
  const drv = dk
    ? wkmS
      ? `<b class="v">${wkmS} км</b><small>${wtS}${upS ? ' ·' + upS : ' пешком'}</small>`
      : `<b class="v">пешком</b><small>и метро</small>`
    : isTrn
      ? `<b class="v">${D.TRN_DAY[k] || r.km + ' км'}</b><small>${wkmS ? `+${wkmS} км${upS}` : isBus ? 'автобус / такси' : 'поезда / канатки'}</small>`
      : wkmS
        ? `<b class="v">${r.km} км · ${durS(r)}</b><small>+${wkmS} км${upS ? ' ·' + upS : ' пешком'}</small>`
        : `<b class="v">${r.km} км</b><small>${dur(r)}</small>`;

  const f = S.WX && fmtD(S.WX.b[p.b], iso(k));
  const wic = f ? WIc(f.w) : svgI('thr');
  const ss = sunset(k, b.ll);
  const wx = f
    ? `<b class="v">${f.mx}° / ${f.mn}°</b><small>${f.mn <= 1 ? 'гололёд' : 'прогноз'} · закат ${ss}</small>`
    : `<b class="v">${b.w}</b><small>норма · закат ${ss}</small>`;
  const wxd = S.WXERR
    ? `<i class="wxd" title="Нет сети${f ? ' · прогноз от ' + dtf(S.WX.t) : ''}" aria-label="нет сети"></i>`
    : '';
  const ix0 = S.SEQ.findIndex(x => x.d === k);
  const last = ix0 === S.SEQ.length - 1;
  const drvIco = dk ? 'wlk' : isBus ? 'bus' : isTrn ? 'trn' : 'car';

  return `<article class="card2" data-ctry="${ctB(p.b)}"><div class="chd"><div class="num numc" style="--cc:var(--c-${ctB(p.b)})">${dd}</div><div><div class="nm one">${d.t}</div><div class="sub one">${d.wd}, ${dd} <i class="mf">${monFull(k)}</i><i class="ms">${monShort(k)}</i> · ${k === '8.02' ? 'вылет из Будапешта (BUD)' : 'ночь: ' + shortN(b.n)}</div></div><button class="x" data-xday aria-label="К базе">${svgI('x', '')}</button></div>
<div class="row dr2"><div>${svgI(drvIco)}<span>${drv}</span></div><div>${wic}<span>${wx}</span>${wxd}</div></div>${k === TD0 && nowLine(k) ? `<div class="nowl" data-k="${k}">${nowLine(k)}</div>` : ''}${elvHtml(k, p.walk === 1)}
<div class="acts"><button class="btn btn-primary" data-dsh="${k}" data-t="pl">Места <span>${cnt}</span></button><button class="btn btn-secondary" data-dsh="${k}" data-t="days"><i class="ll">Расписание</i><i class="sl">План</i></button>${ix0 > 0 ? `<button class="btn btn-secondary btn-icon" data-seq="${ix0 - 1}" aria-label="Назад"${last ? ' style="flex:0 0 80px;border-radius:999px"' : ''}>${svgI('cl')}</button>` : ''}${last ? '' : `<button class="btn btn-secondary btn-icon" data-seq="${ix0 + 1}" aria-label="Дальше"${ix0 === 0 ? ' style="flex:0 0 80px;border-radius:999px"' : ''}>${svgI('cr')}</button>`}</div></article>`;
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

export function selectDay(k, anim = true) {
  if (!D.DAYPLAN[k]) return;
  const dx = S.lastDay ? Math.sign(D.DKEYS.indexOf(k) - D.DKEYS.indexOf(S.lastDay)) : 0;
  S.lastDay = k;
  S.FLY_ANIM = anim;
  S.DAY = k;
  S.LEGM = null;
  S.cur = D.DAYPLAN[k].b + 1;
  setCtry(ctB(D.DAYPLAN[k].b));
  hidePop();
  closeSheet();
  document.querySelectorAll('.sg').forEach((e, j) => e.classList.toggle('on', j === S.cur - 1));
  markStrip();
  const cards = $('#cards');
  cards.innerHTML = dayCard(k);
  cards.scrollLeft = 0;
  animateCards(dx);
  layout();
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
}

export function exitDay(i) {
  S.DAY = null;
  S.lastDay = null;
  markStrip();
  const cards = $('#cards');
  cards.innerHTML = S.ch;
  animateCards();
  layout();
  paintWx();
  updOff();
  toCard(cards.children[CI(i)]);
  focus(i, true, false);
}

export function openLeg(i, anim = true, fromDay = true) {
  if (!legB(i) || i < 1) return;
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
    cards.innerHTML = legCard(i);
    cards.scrollLeft = 0;
    animateCards();
    layout();
    renderEndLeg(anim);
    return;
  }
  hidePop();
  closeSheet();
  cards.innerHTML = legCard(i);
  cards.scrollLeft = 0;
  animateCards();
  layout();
  focus(i + 1, anim, true);
}

export function exitLeg(c) {
  S.LEGM = null;
  const cards = $('#cards');
  cards.innerHTML = S.ch;
  animateCards();
  layout();
  paintWx();
  updOff();
  toCard(cards.children[CI(c)]);
  focus(c, true, false);
}

export function focus(i, anim = true, leg = false) {
  S.FLY_ANIM = anim;
  S.cur = i;
  S.LEG = !!leg && i > 1;
  setCtry(i > 0 ? ctB(i - 1) : 'fr');
  hidePop();
  document.querySelectorAll('.sg').forEach((e, j) => e.classList.toggle('on', i === 0 || j === i - 1));
  const cards = $('#cards');
  [...cards.children].forEach((c, j) =>
    c.classList.toggle('cur', !S.DAY && !S.LEGM && !!S.CARD[j] && S.CARD[j].c === i)
  );
  render(anim);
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
  clearTimeout(_scrollDebounce);
  _progScrollUntil = Date.now() + (sm ? 550 : 220);
  const b = sm ? 'smooth' : 'auto';
  if (WIDE()) {
    cards.scrollTo({
      top: Math.max(0, cards.scrollTop + el.getBoundingClientRect().top - $('#top').getBoundingClientRect().bottom - 10),
      behavior: b
    });
  } else {
    cards.scrollTo({
      left: el.offsetLeft - (cards.clientWidth - el.offsetWidth) / 2,
      behavior: b
    });
  }
}

export function goCard(i, leg = false) {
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
  toCard(i, true);
  if (i !== S.cur || S.LEG) focus(i, true, false);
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

function buildOverviewCards() {
  S.SEQ = D.DKEYS.map(k => ({ d: k }));
  S.CARD = [{ c: 0, l: false }];
  D.B.forEach((_, i) => S.CARD.push({ c: i + 1, l: false }));

  let ch = `<article class="card2 ov" data-ctry="fr"><div class="chd"><div class="num">${svgI('pln', '')}</div><div><div class="nm">Eurotour</div><div class="sub cleg"><span><i style="background:var(--c-fr)"></i>FR</span><span><i style="background:var(--c-de)"></i>DE</span><span><i style="background:var(--c-ch)"></i>CH</span><span><i style="background:var(--c-li)"></i>LI</span><span><i style="background:var(--c-at)"></i>AT</span><span><i style="background:var(--c-it)"></i>IT</span><span><i style="background:var(--c-hu)"></i>HU</span></div><div class="wxl">${svgI('car')}<span><b>≈${D.TOT_KM_S} км</b><small>9 баз · авто 12 сут. + 3 поезда</small></span></div></div><div class="nts"><strong>19</strong>ночей</div></div>
<div class="flt"><div><b>Прилёт <small>· ср 20.01</small></b><small>Париж CDG / ORY · до 12:00</small></div><div><b>Вылет <small>· пн 8.02</small></b><small>Будапешт BUD · до 16–17 ч (20д)</small></div></div>
<div class="acts"><button class="btn btn-primary" data-guide="chk">Чеклист и справочник</button><button class="btn btn-secondary" data-guide="bk">Брони</button></div>
<button class="offl" id="offb">${svgI('dl')}<span>Сохранить карту для офлайна</span><em></em></button>
<a class="lgb" href="${goU(D.B[0])}" target="_blank" rel="noopener">${svgI('trn')}<span>Париж (RER B / M14)</span><em>${D.B[0].leg.t} · ${D.B[0].leg.k}</em>${svgI('cr')}</a></article>`;

  D.B.forEach((b, i) => {
    const nx = legB(i + 1);
    const nxIco = nx.leg.bus ? 'bus' : nx.leg.trn ? 'trn' : 'car';
    ch += `<article class="card2" data-ctry="${ctB(i)}"><div class="chd"><div class="num numc" style="--cc:var(--c-${ctB(i)})">${i + 1}</div><div><div class="nm">${b.n}</div><div class="sub">${b.c} · ${b.dt}</div><div class="wxl">${svgI('thr')}<span id="wx${i}"><b>${b.w}</b><small>${b.wn}</small></span></div></div><div class="nts"><strong>${b.ni}</strong>${nw(b.ni)}</div></div>
<div class="dts">${b.days.map(d => `<button class="dtc${d.d === TD0 ? ' now' : ''}" data-day="${d.d}" aria-label="${d.d} · ${d.t} — на карте">${d.d.split('.')[0]}<small>${d.wd}</small></button>`).join('')}</div>
<div class="acts"><button class="btn btn-primary" data-sh="${i}" data-t="pl">Места <span>${new Set(b.all.filter(s => ownB(s, i)).map(s => s[0])).size}</span></button><button class="btn btn-secondary" data-sh="${i}" data-t="days"><i class="ll">Расписание</i><i class="sl">План</i></button><button class="btn btn-secondary btn-icon" data-sh="${i}" data-t="home" aria-label="Жильё">${svgI('bed')}</button></div><button class="lgb" data-lg="${i + 1}">${svgI(nxIco)}<span>${shortN(nx.n)}</span><em>${nx.leg.t} · ${nx.leg.k}</em>${svgI('cr')}</button></article>`;
  });

  S.ch = ch;
  const cards = $('#cards');
  if (cards) {
    cards.innerHTML = ch;
    animateCards(0, 120);
  }
}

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
    if (S.DAY && cards) cards.innerHTML = dayCard(S.DAY);
  };

  const cards = $('#cards');
  if (!cards) return;

  cards.addEventListener('scroll', () => {
    if (S.DAY || S.LEGM || WIDE() || Date.now() < _progScrollUntil) return;
    clearTimeout(_scrollDebounce);
    _scrollDebounce = setTimeout(() => {
      if (S.DAY || S.LEGM || WIDE() || Date.now() < _progScrollUntil) return;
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
      if (x && (x.c !== S.cur || x.l !== S.LEG)) focus(x.c, true, x.l);
    }, 90);
  });

  cards.onclick = e => {
    if (e.target.closest('#offb')) {
      offToggle();
      return;
    }
    if (WIDE() && !S.DAY && !S.LEGM) {
      const a = e.target.closest('.card2');
      const x = a && S.CARD[[...cards.children].indexOf(a)];
      if (x && x.c !== S.cur && !e.target.closest('[data-go],[data-lg],a')) focus(x.c, true, false);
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
      exitDay(D.DAYPLAN[S.DAY].b + 1);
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
  cards.addEventListener(
    'touchstart',
    e => {
      x0 = e.touches[0].clientX;
      y0 = e.touches[0].clientY;
    },
    { passive: true }
  );
  cards.addEventListener('touchend', e => {
    if (!S.DAY) return;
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
  });

  wSwipe(cards, d => {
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
