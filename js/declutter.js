// Eurotour · Map label & pill decluttering engine

import { S } from './state.js';

let _dcRaf = 0;
let _dcTimer = null;

// Candidate offsets (px) covering N/S/E/W and diagonals at 18 / 30 / 44 px
const PILL_SHIFTS = [
  [0, 0],
  [0, -18], [0, 18], [-18, 0], [18, 0],
  [-18, -18], [18, -18], [-18, 18], [18, 18],
  [0, -30], [0, 30], [-30, 0], [30, 0],
  [-30, -30], [30, -30], [-30, 30], [30, 30],
  [0, -44], [0, 44], [-44, 0], [44, 0],
  [-44, -30], [44, -30], [-44, 30], [44, 30],
  [-44, -44], [44, -44], [-44, 44], [44, 44]
];

export function schedDeclutter(delay = 0) {
  if (delay > 0) {
    clearTimeout(_dcTimer);
    _dcTimer = setTimeout(() => {
      _dcTimer = null;
      schedDeclutter(0);
    }, delay);
    return;
  }
  clearTimeout(_dcTimer);
  _dcTimer = null;
  if (_dcRaf) return;
  _dcRaf = requestAnimationFrame(() => {
    _dcRaf = 0;
    declutter();
  });
}

function setDir(t, d) {
  const tt = t.m.getTooltip();
  if (!tt || tt.options.direction === d) return;
  tt.options.direction = d;
  tt.options.offset =
    d === 'left'
      ? [-t.w / 2 - 2, 0]
      : d === 'right'
        ? [t.w / 2 + 2, 0]
        : d === 'top'
          ? [0, -t.hh / 2 - 2]
          : [0, t.hh / 2 + 2];
  tt.update();
}

function baseBox(cx, cy, w, hh, tw, th, d) {
  if (d === 'right') return { left: cx + w / 2 + 2, top: cy - th / 2, right: cx + w / 2 + 2 + tw, bottom: cy + th / 2, width: tw, height: th };
  if (d === 'left') return { left: cx - w / 2 - 2 - tw, top: cy - th / 2, right: cx - w / 2 - 2, bottom: cy + th / 2, width: tw, height: th };
  if (d === 'top') return { left: cx - tw / 2, top: cy - hh / 2 - 2 - th, right: cx + tw / 2, bottom: cy - hh / 2 - 2, width: tw, height: th };
  return { left: cx - tw / 2, top: cy + hh / 2 + 2, right: cx + tw / 2, bottom: cy + hh / 2 + 2 + th, width: tw, height: th };
}

function overlapArea(r, p) {
  const ox = Math.min(r.right, p.right) - Math.max(r.left, p.left);
  if (ox <= 0) return 0;
  const oy = Math.min(r.bottom, p.bottom) - Math.max(r.top, p.top);
  if (oy <= 0) return 0;
  return ox * oy;
}

export function declutter() {
  const W = innerWidth;
  const H = innerHeight;
  const topH = S.topH;
  const cardsH = S.cardsH;
  const SW = S.SW;

  const hit = (r, p) => !(r.right < p.left + 1 || r.left > p.right - 1 || r.bottom < p.top + 1 || r.top > p.bottom - 1);
  const ov = (r, p) => !(r.right <= p.left + 1 || r.left >= p.right - 1 || r.bottom <= p.top + 1 || r.top >= p.bottom - 1);
  const inBox = r => r.top >= topH + 2 && r.left >= SW + 4 && r.bottom <= H - cardsH - 2 && r.right <= W - 4;
  const onScreen = r => r.right > SW && r.left < W && r.bottom > topH && r.top < H - cardsH;

  // Phase 1: reset dynamic styles (writes only)
  const rawEls = [...document.querySelectorAll('.leaflet-tooltip.lb')];
  rawEls.forEach(e => {
    if (e.style.visibility) e.style.visibility = '';
    if (e.style.marginLeft) e.style.marginLeft = '';
    if (e.style.marginTop) e.style.marginTop = '';
  });

  // Phase 2: measure markers and base tooltips
  const placed = [...document.querySelectorAll('.bm,.sm,.dn,.zi .pk,.xf')]
    .map(e => e.getBoundingClientRect())
    .filter(r => r.width > 0 && r.height > 0);

  const baseMeta = S.BT.map(t => {
    const tt = t.m.getTooltip();
    if (!tt || !tt._container || !tt._map) return null;
    const ownEl = t.m.getElement();
    const own = ownEl && ownEl.getBoundingClientRect();
    const tr = tt._container.getBoundingClientRect();
    return { t, tt, own, tr };
  }).filter(Boolean);

  // Phase 3a: resolve & apply base label flips BEFORE placing pills/sight labels
  const flipped = [];
  baseMeta.forEach(({ t, tt, own, tr }) => {
    const cx = own ? (own.left + own.right) / 2 : tr.left;
    const cy = own ? (own.top + own.bottom) / 2 : tr.top;
    const tw = tr.width;
    const th = tr.height;
    let bestD = null;
    let bestR = null;
    for (const d of [t.d, ...['right', 'left', 'bottom', 'top'].filter(x => x !== t.d)]) {
      const r = baseBox(cx, cy, t.w, t.hh, tw, th, d);
      if (
        r.left >= SW + 6 &&
        r.right <= W - 6 &&
        r.top >= topH &&
        r.bottom <= H - cardsH &&
        !placed.some(p => (!own || p.left !== own.left || p.top !== own.top) && ov(r, p))
      ) {
        bestD = d;
        bestR = r;
        break;
      }
    }
    if (!bestD) {
      bestD = t.d;
      bestR = baseBox(cx, cy, t.w, t.hh, tw, th, bestD);
      if (bestR.left < SW + 6) {
        bestD = 'right';
        bestR = baseBox(cx, cy, t.w, t.hh, tw, th, 'right');
      } else if (bestR.right > W - 6) {
        bestD = 'left';
        bestR = baseBox(cx, cy, t.w, t.hh, tw, th, 'left');
      }
    }
    if (tt.options.direction !== bestD) {
      setDir(t, bestD);
      flipped.push({ tt, fallback: bestR });
    } else {
      placed.push(bestR);
    }
  });

  // Re-measure flipped base tooltips so pill placement sees their true final rects
  flipped.forEach(({ tt, fallback }) => {
    const r = tt._container ? tt._container.getBoundingClientRect() : fallback;
    placed.push(r && r.width > 0 ? r : fallback);
  });

  // Phase 3b: measure & place pills and sight labels
  const selEl = document.querySelector('.leaflet-tooltip.sel');
  const selTx = selEl && selEl.textContent;

  const pri = e => {
    if (e.classList.contains('sel')) return 5;
    if (e.classList.contains('lbase')) return 4;
    if (e.classList.contains('llift')) return e.classList.contains('sh') ? 3.4 : 3.7;
    if (e.classList.contains('lwk')) return 3.6;
    if (e.classList.contains('lleg')) return 3;
    return 2;
  };

  const els = rawEls
    .filter(e => !e.classList.contains('lbase'))
    .map(e => ({
      e,
      pri: pri(e),
      r0: e.getBoundingClientRect(),
      sel: e.classList.contains('sel'),
      wk: e.classList.contains('lwk'),
      liftKeep: e.classList.contains('llift') && !e.classList.contains('sh'),
      pill: e.classList.contains('lwk') || e.classList.contains('lleg') || e.classList.contains('llift')
    }))
    .sort((a, b) => b.pri - a.pri);

  els.forEach(({ e, r0, sel, wk, liftKeep, pill }) => {
    if (sel) {
      placed.push(r0);
      return;
    }
    if (selTx && e.textContent === selTx) {
      e.style.visibility = 'hidden';
      return;
    }
    if (!r0.width || !r0.height) return;

    if (pill) {
      let ok = false;
      for (const [dx, dy] of PILL_SHIFTS) {
        const r = {
          left: r0.left + dx,
          right: r0.right + dx,
          top: r0.top + dy,
          bottom: r0.bottom + dy,
          width: r0.width,
          height: r0.height
        };
        if (inBox(r) && !placed.some(p => hit(r, p))) {
          if (dx) e.style.marginLeft = dx + 'px';
          if (dy) e.style.marginTop = dy + 'px';
          placed.push(r);
          ok = true;
          break;
        }
      }

      if (!ok) {
        // Non-sh cableway pills (e.g. 23.01 Männlichen–Wengen) stay visible whenever
        // on screen by selecting the lowest-overlap candidate position.
        if (liftKeep && onScreen(r0)) {
          let best = null;
          let bestScore = Infinity;
          for (const [dx, dy] of PILL_SHIFTS) {
            const r = {
              left: r0.left + dx,
              right: r0.right + dx,
              top: r0.top + dy,
              bottom: r0.bottom + dy,
              width: r0.width,
              height: r0.height
            };
            let ovSum = 0;
            for (const p of placed) ovSum += overlapArea(r, p);
            const oob =
              Math.max(0, SW + 4 - r.left) +
              Math.max(0, r.right - (W - 4)) +
              Math.max(0, topH + 2 - r.top) +
              Math.max(0, r.bottom - (H - cardsH - 2));
            const score = ovSum + oob * 80 + Math.hypot(dx, dy) * 0.5;
            if (score < bestScore) {
              bestScore = score;
              best = { dx, dy, r };
            }
          }
          if (best) {
            if (best.dx) e.style.marginLeft = best.dx + 'px';
            if (best.dy) e.style.marginTop = best.dy + 'px';
            placed.push(best.r);
          }
        } else if (wk && inBox(r0)) {
          e.style.marginTop = '-20px';
          placed.push(r0);
        } else {
          e.style.visibility = 'hidden';
        }
      }
      return;
    }

    if (!inBox(r0) || placed.some(p => hit(r0, p))) e.style.visibility = 'hidden';
    else placed.push(r0);
  });
}
