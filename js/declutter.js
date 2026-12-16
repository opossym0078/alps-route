// Eurotour · Map label, pill decluttering & .xf non-occlusion engine

import { S } from './state.js';

let _dcRaf = 0;
let _dcTimer = null;

// Screen-space non-occlusion thresholds for .dn / .pk / .sm near .xf rings
const XF_MIN_DIST = 26;
const XF_TRIGGER_DIST = 28;
const XF_PUSH_RADII = [26, 30, 34, 38];
const XF_HALO_PAD = 4;
const BASE_GAP_X = 6;
const BASE_GAP_Y = 4;
const ANGLE_STEPS = [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180].map(a => (a * Math.PI) / 180);

// Candidate pill offsets (px) covering N/S/E/W and diagonals at 18 / 30 / 44 / 56 px
const PILL_SHIFTS = [
  [0, 0],
  [0, -18], [0, 18], [-18, 0], [18, 0],
  [-18, -18], [18, -18], [-18, 18], [18, 18],
  [0, -30], [0, 30], [-30, 0], [30, 0],
  [-30, -30], [30, -30], [-30, 30], [30, 30],
  [0, -44], [0, 44], [-44, 0], [44, 0],
  [-44, -30], [44, -30], [-44, 30], [44, 30],
  [-44, -44], [44, -44], [-44, 44], [44, 44],
  [0, -56], [0, 56], [-56, 0], [56, 0]
];

export function cancelDeclutter() {
  if (_dcTimer) {
    clearTimeout(_dcTimer);
    _dcTimer = null;
  }
  if (_dcRaf) {
    cancelAnimationFrame(_dcRaf);
    _dcRaf = 0;
  }
}

export function schedDeclutter(delay = 0) {
  if (delay > 0) {
    cancelDeclutter();
    _dcTimer = setTimeout(() => {
      _dcTimer = null;
      schedDeclutter(0);
    }, delay);
    return;
  }
  if (_dcTimer) {
    clearTimeout(_dcTimer);
    _dcTimer = null;
  }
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
      ? [-t.w / 2 - BASE_GAP_X, 0]
      : d === 'right'
        ? [t.w / 2 + BASE_GAP_X, 0]
        : d === 'top'
          ? [0, -t.hh / 2 - BASE_GAP_Y]
          : [0, t.hh / 2 + BASE_GAP_Y];
  if (typeof tt._updatePosition === 'function' && tt._map) tt._updatePosition();
  else tt.update();
}

function baseBox(cx, cy, w, hh, tw, th, d) {
  if (d === 'right') return { left: cx + w / 2 + BASE_GAP_X, top: cy - th / 2, right: cx + w / 2 + BASE_GAP_X + tw, bottom: cy + th / 2, width: tw, height: th };
  if (d === 'left') return { left: cx - w / 2 - BASE_GAP_X - tw, top: cy - th / 2, right: cx - w / 2 - BASE_GAP_X, bottom: cy + th / 2, width: tw, height: th };
  if (d === 'top') return { left: cx - tw / 2, top: cy - hh / 2 - BASE_GAP_Y - th, right: cx + tw / 2, bottom: cy - hh / 2 - BASE_GAP_Y, width: tw, height: th };
  return { left: cx - tw / 2, top: cy + hh / 2 + BASE_GAP_Y, right: cx + tw / 2, bottom: cy + hh / 2 + BASE_GAP_Y + th, width: tw, height: th };
}

function overlapArea(r, p) {
  const ox = Math.min(r.right, p.right) - Math.max(r.left, p.left);
  if (ox <= 0) return 0;
  const oy = Math.min(r.bottom, p.bottom) - Math.max(r.top, p.top);
  if (oy <= 0) return 0;
  return ox * oy;
}

function padRect(r, pad) {
  return {
    left: r.left - pad,
    top: r.top - pad,
    right: r.right + pad,
    bottom: r.bottom + pad,
    width: r.width + pad * 2,
    height: r.height + pad * 2
  };
}

function unshiftRect(r, ox, oy) {
  if (!ox && !oy) return r;
  return {
    left: r.left - ox,
    right: r.right - ox,
    top: r.top - oy,
    bottom: r.bottom - oy,
    width: r.width,
    height: r.height
  };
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

  // Phase 1: Pure DOM read batch (zero preceding writes; recover natural rects via stored offsets)
  const rawIcons = [...document.querySelectorAll('.dn,.zi .pk,.sm')];
  const rawEls = [...document.querySelectorAll('.leaflet-tooltip.lb')];

  const xfItems = [...document.querySelectorAll('.xf')]
    .map(el => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      return {
        cx: (r.left + r.right) / 2,
        cy: (r.top + r.bottom) / 2,
        r,
        padded: padRect(r, XF_HALO_PAD)
      };
    })
    .filter(Boolean);

  const bmRects = [...document.querySelectorAll('.bm')]
    .map(e => e.getBoundingClientRect())
    .filter(r => r.width > 0 && r.height > 0);

  const stRects = [...document.querySelectorAll('.st-dot')]
    .map(e => e.getBoundingClientRect())
    .filter(r => r.width > 0 && r.height > 0);

  const iconItems = rawIcons
    .map(el => {
      const rawR = el.getBoundingClientRect();
      if (!rawR.width || !rawR.height) return null;
      const ox = el._dcOx || 0;
      const oy = el._dcOy || 0;
      const r = unshiftRect(rawR, ox, oy);
      return {
        el,
        ox,
        oy,
        r,
        cx: (r.left + r.right) / 2,
        cy: (r.top + r.bottom) / 2
      };
    })
    .filter(Boolean);

  const baseMeta = S.BT.map(t => {
    const tt = t.m.getTooltip();
    if (!tt || !tt._container || !tt._map) return null;
    const ownEl = t.m.getElement();
    const own = ownEl && ownEl.getBoundingClientRect();
    const tr = tt._container.getBoundingClientRect();
    if (tr.width > 0 && tr.height > 0) {
      tt._w = Math.round(tr.width);
      tt._h = Math.round(tr.height);
    }
    return { t, tt, own, tr };
  }).filter(Boolean);

  const selEl = document.querySelector('.leaflet-tooltip.sel');
  const selTx = selEl && selEl.textContent;

  const pri = e => {
    if (e.classList.contains('sel')) return 5;
    if (e.classList.contains('lbase')) return 4;
    if (e.classList.contains('llift')) return e.classList.contains('sh') ? 3.4 : 3.8;
    if (e.classList.contains('lleg') && e.classList.contains('trn') && !e.classList.contains('sh')) return 3.7;
    if (e.classList.contains('lxfer')) return 3.65;
    if (e.classList.contains('lwk')) return 3.55;
    if (e.classList.contains('lleg')) return 3;
    if (e.classList.contains('mid-lb')) return 1.8;
    return 2;
  };

  const els = rawEls
    .filter(e => !e.classList.contains('lbase'))
    .map(e => {
      const isLift = e.classList.contains('llift');
      const isLeg = e.classList.contains('lleg');
      const isXfer = e.classList.contains('lxfer');
      const isWk = e.classList.contains('lwk');
      const isSh = e.classList.contains('sh');
      const rawR = e.getBoundingClientRect();
      const tx = e._dcTx || 0;
      const ty = e._dcTy || 0;
      return {
        e,
        tx,
        ty,
        pri: pri(e),
        r0: unshiftRect(rawR, tx, ty),
        sel: e.classList.contains('sel'),
        wk: isWk,
        keepVis: (isLift && !isSh) || (isLeg && e.classList.contains('trn') && !isSh) || isXfer,
        pill: isWk || isXfer || isLeg || isLift
      };
    })
    .sort((a, b) => b.pri - a.pri);

  // Phase 2: Pure JS layout solver (zero DOM reads or writes)
  const iconWrites = [];
  const iconRects = [];

  iconItems.forEach(item => {
    let nearest = null;
    let minD = Infinity;
    let touchesXf = false;
    for (const x of xfItems) {
      const d = Math.hypot(item.cx - x.cx, item.cy - x.cy);
      if (d < minD) {
        minD = d;
        nearest = x;
      }
      if (overlapArea(item.r, x.padded) > 0) touchesXf = true;
    }

    if (nearest && (minD < XF_TRIGGER_DIST || touchesXf)) {
      const baseAngle = minD >= 2 ? Math.atan2(item.cy - nearest.cy, item.cx - nearest.cx) : -Math.PI / 4;
      let bestDx = 0;
      let bestDy = 0;
      let bestRect = item.r;
      let bestScore = Infinity;

      for (const rad of XF_PUSH_RADII) {
        for (const dAng of ANGLE_STEPS) {
          const ang = baseAngle + dAng;
          const tx = nearest.cx + rad * Math.cos(ang);
          const ty = nearest.cy + rad * Math.sin(ang);
          const dx = Math.round(tx - item.cx);
          const dy = Math.round(ty - item.cy);
          const candR = {
            left: item.r.left + dx,
            right: item.r.right + dx,
            top: item.r.top + dy,
            bottom: item.r.bottom + dy,
            width: item.r.width,
            height: item.r.height
          };
          const candCx = item.cx + dx;
          const candCy = item.cy + dy;
          let score = Math.abs(dAng) * 18 + (rad - XF_PUSH_RADII[0]) * 8;

          for (const x of xfItems) {
            const rawOv = overlapArea(candR, x.r);
            if (rawOv > 0) score += 50000 + rawOv * 500;
            const padOv = overlapArea(candR, x.padded);
            if (padOv > 0) score += 10000 + padOv * 200;
            const distXf = Math.hypot(candCx - x.cx, candCy - x.cy);
            if (distXf < XF_MIN_DIST) score += 10000 + (XF_MIN_DIST - distXf) * 200;
          }
          for (const br of bmRects) {
            const bov = overlapArea(candR, br);
            if (bov > 0) score += 800 + bov * 20;
          }
          for (const ir of iconRects) {
            const iov = overlapArea(candR, ir);
            if (iov > 0) score += 400 + iov * 12;
          }
          if (candR.left < SW + 4 || candR.right > W - 4 || candR.top < topH + 2 || candR.bottom > H - cardsH - 2) {
            score += 600;
          }

          if (score < bestScore) {
            bestScore = score;
            bestDx = dx;
            bestDy = dy;
            bestRect = candR;
          }
        }
      }

      if (bestDx !== item.ox || bestDy !== item.oy) {
        iconWrites.push([item.el, bestDx, bestDy]);
      }
      iconRects.push(bestRect);
    } else {
      if (item.ox || item.oy) {
        iconWrites.push([item.el, 0, 0]);
      }
      iconRects.push(item.r);
    }
  });

  // Assemble obstacle rects (with +4 px halo on every .xf ring)
  const xfRects = xfItems.map(x => x.padded);
  const placed = [...xfRects, ...bmRects, ...stRects, ...iconRects];

  // Solve base label directions analytically before placing pills/sight labels
  const dirWrites = [];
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
      dirWrites.push([t, bestD]);
    }
    placed.push(bestR);
  });

  // Solve pills and sight labels
  const pillWrites = [];
  els.forEach(({ e, tx, ty, r0, sel, wk, keepVis, pill }) => {
    if (sel) {
      placed.push(r0);
      if (tx || ty || e.style.visibility) pillWrites.push([e, 0, 0, '']);
      return;
    }
    if (selTx && e.textContent === selTx) {
      if (tx || ty || e.style.visibility !== 'hidden') pillWrites.push([e, 0, 0, 'hidden']);
      return;
    }
    if (!r0.width || !r0.height) {
      if (tx || ty || e.style.visibility) pillWrites.push([e, 0, 0, '']);
      return;
    }

    if (pill) {
      let nextDx = 0;
      let nextDy = 0;
      let nextVis = '';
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
          nextDx = dx;
          nextDy = dy;
          placed.push(r);
          ok = true;
          break;
        }
      }

      if (!ok) {
        if ((keepVis || wk) && onScreen(r0)) {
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
            let xfOv = 0;
            for (const x of xfRects) xfOv += overlapArea(r, x);
            let ovSum = 0;
            for (const p of placed) ovSum += overlapArea(r, p);
            const oob =
              Math.max(0, SW + 4 - r.left) +
              Math.max(0, r.right - (W - 4)) +
              Math.max(0, topH + 2 - r.top) +
              Math.max(0, r.bottom - (H - cardsH - 2));
            const score = xfOv * 500 + ovSum + oob * 80 + Math.hypot(dx, dy) * 0.4;
            if (score < bestScore) {
              bestScore = score;
              best = { dx, dy, r, xfOv, oob };
            }
          }
          if (best && (keepVis || (best.xfOv === 0 && best.oob === 0))) {
            nextDx = best.dx;
            nextDy = best.dy;
            placed.push(best.r);
          } else {
            nextVis = 'hidden';
          }
        } else {
          nextVis = 'hidden';
        }
      }

      if (nextDx !== tx || nextDy !== ty || e.style.visibility !== nextVis) {
        pillWrites.push([e, nextDx, nextDy, nextVis]);
      }
      return;
    }

    const nextVis = !inBox(r0) || placed.some(p => hit(r0, p)) ? 'hidden' : '';
    if (!nextVis) placed.push(r0);
    if (tx || ty || e.style.visibility !== nextVis) {
      pillWrites.push([e, 0, 0, nextVis]);
    }
  });

  // Phase 3: Pure DOM write batch (CSS custom props --ox/--oy drive transform: translate() in map.css;
  // independent CSS translate shifts pills on GPU without touching Leaflet's style.transform)
  iconWrites.forEach(([el, dx, dy]) => {
    el._dcOx = dx;
    el._dcOy = dy;
    if (el.style.transform) el.style.transform = '';
    if (dx || dy) {
      el.style.setProperty('--ox', dx + 'px');
      el.style.setProperty('--oy', dy + 'px');
    } else {
      el.style.removeProperty('--ox');
      el.style.removeProperty('--oy');
    }
  });

  dirWrites.forEach(([t, bestD]) => setDir(t, bestD));

  pillWrites.forEach(([e, dx, dy, vis]) => {
    e._dcTx = dx;
    e._dcTy = dy;
    const tr = dx || dy ? `${dx}px ${dy}px` : '';
    if (e.style.translate !== tr) e.style.translate = tr;
    if (e.style.visibility !== vis) e.style.visibility = vis;
  });
}
