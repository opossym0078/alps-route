// Eurotour · ES-module entry point, multi-trip switcher, boot sequence & global UX handlers

import {
  S,
  $,
  DARK,
  WIDE,
  RM,
  TODAY,
  escH,
  escAttr,
  lsSet,
  setCtry,
  resolveAutoTrip,
  setActiveTripState,
  showToast
} from './state.js';
import {
  D,
  isSingleBase,
  nw,
  getTripSeq,
  bumpTripSeq,
  loadTripsRegistry,
  loadTripCore,
  ensurePlacesExtra,
  ensureViewpoints,
  ensureGuide
} from './data.js';
import {
  initMap,
  resetMapForTrip,
  layout,
  render,
  renderEndLeg,
  renderViewpoints,
  syncVpBtn,
  toggleViewpoints,
  closePop,
  refreshPopMetrics,
  placePop
} from './map.js';
import { openGuide, closeSheet, resetSheetCache, initSheetEvents, wSwipe } from './ui-sheet.js';
import {
  CI,
  initStrip,
  initCards,
  selectDay,
  exitDay,
  openLeg,
  exitLeg,
  focus,
  goCard,
  toCard,
  stepSeq
} from './ui-cards.js';
import { initWeather } from './weather.js';
import { initGps } from './gps.js';
import { initOffline, resetOfflineForTrip, updOff } from './offline.js';

// Global error safety boundary (graceful toast, throttled, never silent crash)
let _lastErrToast = 0;
function reportRuntimeError(err) {
  console.error('[Eurotour]', err);
  const now = Date.now();
  if (now - _lastErrToast > 5000) {
    _lastErrToast = now;
    showToast('Произошла ошибка — попробуйте повторить действие', 4200);
  }
}

addEventListener('error', e => {
  if (e && e.message && /ResizeObserver loop/i.test(e.message)) return;
  reportRuntimeError(e.error || e.message || e);
});

addEventListener('unhandledrejection', e => {
  reportRuntimeError(e.reason || e);
});

// Android MainActivity.java hardware Back button & desktop Escape contract
// Priority: #tripMenu -> #sheet -> #pop -> DAY -> LEGM -> cur > 0 -> 0 (allow exit)
function closeTripMenu() {
  const menu = $('#tripMenu');
  const btn = $('#tripBtn');
  if (menu && !menu.hidden) menu.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function eurotourBack() {
  const menu = $('#tripMenu');
  if (menu && !menu.hidden) {
    closeTripMenu();
    return 1;
  }
  const sheet = $('#sheet');
  const pop = $('#pop');
  if (sheet && sheet.classList.contains('on')) {
    closeSheet();
    return 1;
  }
  if (pop && pop.classList.contains('on')) {
    closePop();
    return 1;
  }
  if (S.DAY && D.DAYPLAN && D.DAYPLAN[S.DAY]) {
    exitDay(isSingleBase() ? 0 : D.DAYPLAN[S.DAY].b + 1);
    return 1;
  }
  if (S.LEGM) {
    exitLeg(Math.min(S.LEGM, D.B.length));
    return 1;
  }
  if (S.cur > 0) {
    goCard(0);
    return 1;
  }
  return 0;
}

window.EurotourBack = eurotourBack;

function applyTheme() {
  const d = DARK();
  S.GREY = d ? '#6f6966' : '#9b9797';
  S.GREY4 = d ? '#4f4a47' : '#bab6b6';
  if (S.paintBase) S.paintBase();
  if (S.setTiles) S.setTiles();
}

function curTripIdx() {
  return S.TRIP ? S.TRIPS.findIndex(t => t.id === S.TRIP.id) : 0;
}

function renderTripHeader(trip) {
  if (!trip) return;
  document.title = trip.docTitle || trip.titleLong || 'EuroTour';
  const hLong = $('#top h1 .h-long');
  const hShort = $('#top h1 .h-short');
  const hMin = $('#top h1 .h-min');
  const hDates = $('#top h1 > span');
  if (hLong) hLong.textContent = trip.titleLong || trip.titleShort || '';
  if (hShort) hShort.textContent = trip.titleShort || trip.titleLong || '';
  if (hMin) hMin.textContent = trip.titleMin || trip.titleShort || '';
  if (hDates) hDates.textContent = trip.dates || '';

  const multi = S.TRIPS.length > 1;
  document.body.classList.toggle('has-multi-trip', multi);
  const idx = curTripIdx();

  const peekL = $('#tripPeekL');
  const peekR = $('#tripPeekR');
  if (peekL) {
    const pt = multi && idx > 0 ? S.TRIPS[idx - 1] : null;
    peekL.hidden = !pt;
    if (pt) {
      peekL.style.setProperty('--peek-c', `var(--c-${pt.cc || 'fr'})`);
      peekL.setAttribute('aria-label', `Поездка: ${pt.titleShort || pt.id}`);
    }
  }
  if (peekR) {
    const nt = multi && idx >= 0 && idx < S.TRIPS.length - 1 ? S.TRIPS[idx + 1] : null;
    peekR.hidden = !nt;
    if (nt) {
      peekR.style.setProperty('--peek-c', `var(--c-${nt.cc || 'fr'})`);
      peekR.setAttribute('aria-label', `Поездка: ${nt.titleShort || nt.id}`);
    }
  }

  const tripBtn = $('#tripBtn');
  if (tripBtn) {
    tripBtn.disabled = !multi;
    tripBtn.setAttribute('aria-expanded', 'false');
  }
  const menu = $('#tripMenu');
  if (menu) {
    menu.hidden = true;
    if (multi) {
      menu.innerHTML = S.TRIPS.map((t, i) => {
        const on = i === idx;
        const name = (t.overview && t.overview.title) || t.titleShort || t.id;
        const nights = t.overview && Number(t.overview.nights);
        const meta = [t.dates || '', nights ? `${nights} ${nw(nights)}` : ''].filter(Boolean).join(' · ');
        return `<button class="trip-opt${on ? ' on' : ''}" type="button" role="menuitemradio" aria-checked="${on}" data-trip="${escAttr(t.id)}"><span class="trip-opt-dot" style="background:var(--c-${escAttr(t.cc || 'fr')})"></span><span class="trip-opt-tx"><b>${escH(name)}</b>${meta ? `<small>${escH(meta)}</small>` : ''}</span>${on ? '<svg class="trip-opt-chk" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>' : ''}</button>`;
      }).join('');
    } else {
      menu.innerHTML = '';
    }
  }

  const todayBtn = $('#todayBtn');
  const topEl = $('#top');
  if (todayBtn) {
    const hasToday = !!(S.ACTIVE_TODAY_TRIP && S.ACTIVE_TODAY_KEY);
    todayBtn.hidden = !hasToday;
    if (topEl) topEl.classList.toggle('has-today', hasToday);
    if (hasToday) {
      todayBtn.title = `${S.ACTIVE_TODAY_TRIP.titleShort} · ${S.ACTIVE_TODAY_KEY}`;
    }
  }
}

function animateTopSlide(dir) {
  if (RM()) return;
  const topEl = $('#top');
  if (!topEl || typeof topEl.animate !== 'function') return;
  topEl.animate(
    [
      { transform: `translate3d(${dir > 0 ? 28 : -28}px, 0, 0)`, opacity: 0.72 },
      { transform: 'translate3d(0, 0, 0)', opacity: 1 }
    ],
    { duration: 220, easing: 'cubic-bezier(.22, 1, .36, 1)' }
  );
}

function kickLazyPreloads(trip, seq) {
  ensureViewpoints(trip)
    .then(() => {
      if (seq === getTripSeq()) renderViewpoints();
    })
    .catch(() => {});
  ensurePlacesExtra(trip).catch(() => {});
  ensureGuide(trip).catch(() => {});
  initWeather();
}

export async function switchTrip(
  tripId,
  { selectToday = false, anim = true, userInitiated = false, dayKey = null, slideDir = 0 } = {}
) {
  const trip = S.TRIPS.find(t => t.id === tripId);
  if (!trip) return false;
  if (userInitiated) lsSet('eurotour_last_trip', trip.id);

  const prevIdx = curTripIdx();
  const nextIdx = S.TRIPS.indexOf(trip);
  const dir = slideDir || (prevIdx >= 0 && nextIdx !== prevIdx ? (nextIdx > prevIdx ? 1 : -1) : 0);

  const seq = bumpTripSeq(trip.id);
  closeTripMenu();
  resetMapForTrip();
  resetSheetCache();
  resetOfflineForTrip();

  S.DAY = null;
  S.lastDay = null;
  S.LEGM = null;
  S.LEGD = false;
  S.cur = 0;
  S.LEG = false;

  setActiveTripState(trip, S.TRIPS);
  setCtry(trip.cc || 'fr');
  renderTripHeader(trip);
  if (dir) animateTopSlide(dir);

  try {
    await loadTripCore(trip, seq);
  } catch (err) {
    if (seq !== getTripSeq()) return false;
    console.error('[Eurotour] Trip switch load failed:', err);
    showToast('Не удалось загрузить данные поездки — проверьте сеть', 4200);
    return false;
  }
  if (seq !== getTripSeq()) return false;

  initStrip();
  initCards();
  updOff();

  const targetDay = dayKey || (selectToday && TODAY && D.DAYPLAN[TODAY] ? TODAY : null);
  if (targetDay && D.DAYPLAN[targetDay]) {
    if (isSingleBase()) {
      selectDay(targetDay, anim);
    } else {
      const ti = D.B.map((b, i) => (b.days.some(d => d.d === targetDay) ? i : -1))
        .filter(i => i >= 0)
        .pop();
      if (ti >= 0) focus(ti + 1, false);
      selectDay(targetDay, anim);
    }
  } else {
    focus(0, anim, false);
  }
  syncVpBtn(false);

  requestAnimationFrame(() => {
    if (seq !== getTripSeq()) return;
    setTimeout(() => {
      if (seq === getTripSeq()) kickLazyPreloads(trip, seq);
    }, 0);
  });
  return true;
}

function stepTrip(delta) {
  if (S.TRIPS.length < 2) return;
  const idx = curTripIdx();
  const next = S.TRIPS[idx + delta];
  if (!next) return;
  switchTrip(next.id, { userInitiated: true, slideDir: delta });
}

function initTripCarousel() {
  const topEl = $('#top');
  const peekL = $('#tripPeekL');
  const peekR = $('#tripPeekR');
  const tripBtn = $('#tripBtn');
  const tripMenu = $('#tripMenu');

  if (peekL) peekL.onclick = () => stepTrip(-1);
  if (peekR) peekR.onclick = () => stepTrip(1);
  if (tripBtn && tripMenu) {
    tripBtn.onclick = e => {
      if (S.TRIPS.length < 2) return;
      e.stopPropagation();
      const willOpen = tripMenu.hidden;
      tripMenu.hidden = !willOpen;
      tripBtn.setAttribute('aria-expanded', String(willOpen));
    };
    tripMenu.onclick = e => {
      const b = e.target.closest('[data-trip]');
      if (!b || !b.dataset.trip) return;
      closeTripMenu();
      if (S.TRIP && S.TRIP.id === b.dataset.trip) return;
      switchTrip(b.dataset.trip, { userInitiated: true });
    };
    document.addEventListener('click', e => {
      if (tripMenu.hidden) return;
      if (e.target.closest('#tripMenu,#tripBtn')) return;
      closeTripMenu();
    });
  }

  if (!topEl) return;

  // Desktop horizontal trackpad wheel swipe on #top
  wSwipe(topEl, d => {
    if (S.TRIPS.length > 1) stepTrip(d);
  });

  // Mobile tactile horizontal swipe with live translate3d rubberband feedback
  let active = false;
  let lock = null;
  let sx = 0;
  let sy = 0;
  let dx = 0;
  let t0 = 0;
  let resetTimer = null;

  const clearDragStyles = () => {
    clearTimeout(resetTimer);
    resetTimer = null;
    topEl.style.transition = '';
    topEl.style.transform = '';
    topEl.style.willChange = '';
    if (peekL) peekL.style.transform = '';
    if (peekR) peekR.style.transform = '';
  };

  topEl.addEventListener(
    'touchstart',
    e => {
      if (WIDE() || S.TRIPS.length < 2 || e.touches.length !== 1) {
        active = false;
        return;
      }
      // On narrow cover screens where #strip overflows horizontally, let #strip scroll unimpeded
      const stripEl = e.target.closest && e.target.closest('#strip');
      if (stripEl && stripEl.scrollWidth > stripEl.clientWidth + 2) {
        active = false;
        return;
      }
      clearDragStyles();
      const t = e.touches[0];
      sx = t.clientX;
      sy = t.clientY;
      dx = 0;
      t0 = Date.now();
      lock = null;
      active = true;
    },
    { passive: true }
  );

  topEl.addEventListener(
    'touchmove',
    e => {
      if (!active || e.touches.length !== 1) return;
      const t = e.touches[0];
      const ddx = t.clientX - sx;
      const ddy = t.clientY - sy;
      if (!lock) {
        if (Math.abs(ddx) > 10 || Math.abs(ddy) > 10) {
          if (Math.abs(ddx) > Math.abs(ddy) * 1.2) {
            lock = 'x';
            topEl.style.willChange = 'transform';
            topEl.style.transition = 'none';
          } else {
            lock = 'y';
            active = false;
            return;
          }
        } else {
          return;
        }
      }
      if (lock === 'x') {
        if (e.cancelable) e.preventDefault();
        dx = ddx;
        const idx = curTripIdx();
        const atEdge = (dx > 0 && idx <= 0) || (dx < 0 && idx >= S.TRIPS.length - 1);
        const eff = atEdge ? dx * 0.24 : Math.max(-110, Math.min(110, dx * 0.72));
        topEl.style.transform = `translate3d(${eff.toFixed(1)}px, 0, 0)`;
        if (!atEdge && dx > 0 && peekL && !peekL.hidden) {
          peekL.style.transform = `translate3d(${Math.min(10, dx * 0.12).toFixed(1)}px, 0, 0)`;
        } else if (!atEdge && dx < 0 && peekR && !peekR.hidden) {
          peekR.style.transform = `translate3d(${Math.max(-10, dx * 0.12).toFixed(1)}px, 0, 0)`;
        }
      }
    },
    { passive: false }
  );

  const finishDrag = () => {
    if (!active || lock !== 'x') {
      active = false;
      lock = null;
      return;
    }
    active = false;
    lock = null;
    if (peekL) peekL.style.transform = '';
    if (peekR) peekR.style.transform = '';

    const dt = Date.now() - t0;
    const dir = dx < 0 ? 1 : -1;
    const idx = curTripIdx();
    const target = S.TRIPS[idx + dir];
    const shouldSwitch = !!target && (Math.abs(dx) >= 48 || (Math.abs(dx) >= 28 && dt < 240));

    if (shouldSwitch) {
      clearDragStyles();
      switchTrip(target.id, { userInitiated: true, slideDir: dir });
    } else if (RM()) {
      clearDragStyles();
    } else {
      topEl.style.transition = 'transform .22s cubic-bezier(.22, 1, .36, 1)';
      topEl.style.transform = 'translate3d(0, 0, 0)';
      resetTimer = setTimeout(clearDragStyles, 240);
    }
  };

  topEl.addEventListener('touchend', finishDrag, { passive: true });
  topEl.addEventListener('touchcancel', finishDrag, { passive: true });
}

function initInteractions() {
  // Subtle haptics on interactive taps
  const HAPTIC_SEL = 'button,.btn,.dy,.sg,.pl,.x,.tabs button,a,.card2,.trip-btn,.trip-opt,.trip-peek';
  const hz = n => {
    try {
      if (window.EurotourApp) {
        window.EurotourApp.haptic();
        return;
      }
      navigator.vibrate && navigator.vibrate(n);
    } catch (x) {}
  };
  document.addEventListener(
    'click',
    e => {
      if (e.target.closest(HAPTIC_SEL)) hz(6);
    },
    true
  );

  // Lightweight CSS ripple on interactive taps
  if (!RM()) {
    document.addEventListener(
      'pointerdown',
      e => {
        const el = e.target.closest('.btn,.dtc,.x,.tabs button,.pl');
        if (!el || el.disabled) return;
        const r = el.getBoundingClientRect();
        const s = Math.hypot(r.width, r.height) * 2;
        const sp = document.createElement('span');
        sp.className = 'rp';
        sp.style.cssText =
          'width:' +
          s +
          'px;height:' +
          s +
          'px;left:' +
          (e.clientX - r.left) +
          'px;top:' +
          (e.clientY - r.top) +
          'px';
        el.appendChild(sp);
        const rm = () => sp.remove();
        sp.addEventListener('animationend', rm, { once: true });
        sp.addEventListener('animationcancel', rm, { once: true });
        setTimeout(rm, 600);
      },
      { passive: true }
    );
  }

  // Desktop keyboard navigation (Escape + ArrowLeft / ArrowRight)
  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) {
      return;
    }
    if (e.key === 'Escape') {
      if (eurotourBack()) e.preventDefault();
      return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const sheet = $('#sheet');
      const pop = $('#pop');
      if ((sheet && sheet.classList.contains('on')) || (pop && pop.classList.contains('on'))) return;
      const dir = e.key === 'ArrowRight' ? 1 : -1;
      if (isSingleBase()) {
        const idx = S.DAY ? S.CARD.findIndex(x => x.d === S.DAY) : 0;
        const nextIdx = Math.max(0, Math.min(S.CARD.length - 1, idx + dir));
        if (nextIdx !== idx) {
          if (nextIdx === 0) exitDay(0, true);
          else selectDay(S.CARD[nextIdx].d, true);
          e.preventDefault();
        }
      } else if (S.DAY) {
        if (stepSeq(dir)) e.preventDefault();
      } else if (S.LEGM) {
        const next = S.LEGM + dir;
        if (next >= 1 && next <= D.B.length) {
          openLeg(next);
          e.preventDefault();
        }
      } else if (S.CARD.length) {
        const idx = CI(S.cur);
        const nextIdx = Math.max(0, Math.min(S.CARD.length - 1, idx + dir));
        if (nextIdx !== idx) {
          goCard(S.CARD[nextIdx].c);
          e.preventDefault();
        }
      }
    }
  });

  // Browser Back history guard (no duplicate touchend + 400ms delay)
  const isDeep = () => {
    const sheet = $('#sheet');
    const pop = $('#pop');
    return (
      (sheet && sheet.classList.contains('on')) ||
      (pop && pop.classList.contains('on')) ||
      !!S.DAY ||
      !!S.LEGM ||
      S.cur > 0
    );
  };
  const guard = () => {
    if (!S.G && isDeep()) {
      try {
        history.pushState({ g: 1 }, '');
        S.G = true;
      } catch (e) {}
    }
  };
  document.addEventListener('click', () => queueMicrotask(guard), true);
  addEventListener('popstate', () => {
    S.G = false;
    if (eurotourBack()) setTimeout(guard, 50);
  });
}

function initResizeSync() {
  // Single unified debounced handler merging window.resize + #top ResizeObserver
  let rzTimer = null;
  let lastWide = WIDE();
  let lastTopSize = null;

  const onViewportChange = () => {
    clearTimeout(rzTimer);
    rzTimer = setTimeout(() => {
      const nowWide = WIDE();
      const crossed = nowWide !== lastWide;
      lastWide = nowWide;

      layout();
      if (S.map) S.map.invalidateSize();

      const pop = $('#pop');
      const popOpen = !!(pop && pop.classList.contains('on'));
      if (popOpen) {
        if ((!S.DAY || isSingleBase()) && !S.LEGM && crossed) {
          toCard(S.cur, false);
          requestAnimationFrame(() => toCard(S.cur, false));
        }
        refreshPopMetrics();
        placePop();
      } else if (crossed) {
        if (S.DAY) {
          selectDay(S.DAY, false);
          if (isSingleBase()) requestAnimationFrame(() => toCard(S.cur, false));
        } else if (S.LEGM) {
          openLeg(S.LEGM, false, S.LEGD);
        } else {
          focus(S.cur, false, S.LEG);
          toCard(S.cur, false);
          requestAnimationFrame(() => toCard(S.cur, false));
        }
      }
    }, 150);
  };

  addEventListener('resize', onViewportChange);

  const mqWide = matchMedia('(min-width:760px)');
  if (mqWide.addEventListener) mqWide.addEventListener('change', onViewportChange);
  else if (mqWide.addListener) mqWide.addListener(onViewportChange);

  const topEl = $('#top');
  if (window.ResizeObserver && topEl) {
    new ResizeObserver(() => {
      const sz = topEl.offsetWidth + 'x' + topEl.offsetHeight;
      if (sz === lastTopSize) return;
      const first = lastTopSize === null;
      lastTopSize = sz;
      if (first) {
        layout();
      } else {
        onViewportChange();
      }
    }).observe(topEl);
  }

  ['pageshow', 'visibilitychange'].forEach(ev =>
    addEventListener(ev, () => {
      if (!document.hidden) layout();
    })
  );
}

const FALLBACK_TRIP = {
  id: 'eurotour',
  titleLong: 'EuroTour · 7 стран',
  titleShort: 'EuroTour · 7 стран',
  titleMin: 'EuroTour',
  dates: '20.01–8.02',
  docTitle: 'EuroTour · 20 янв – 8 фев 2027',
  cc: 'fr',
  tz: 'Europe/Berlin',
  tzOffset: 1,
  startIso: '2027-01-20T12:45:00+03:00',
  endIso: '2027-02-08T23:59:59+01:00',
  dataDir: './data',
  chkKey: 'eurotour_chk_v3',
  chkFallback: 'alps_chk_v3',
  offKey: 'eurotour_off_v3',
  offFallback: 'alps_off_v3',
  wxKey: 'alps_wx3',
  offEstMb: 43,
  singleBase: false
};

async function boot() {
  let trips = [];
  try {
    trips = await loadTripsRegistry();
  } catch (err) {
    console.warn('[Eurotour] trips.json load failed, using fallback:', err);
  }
  if (!trips || !trips.length) trips = [FALLBACK_TRIP];
  S.TRIPS = trips;

  const auto = resolveAutoTrip(trips);
  S.ACTIVE_TODAY_TRIP = auto.activeTrip;
  S.ACTIVE_TODAY_KEY = auto.activeDayKey;
  const initialTrip = auto.trip || trips[0];
  const bootSeq = bumpTripSeq(initialTrip.id);
  setActiveTripState(initialTrip, trips);
  setCtry(initialTrip.cc || 'fr');
  renderTripHeader(initialTrip);

  try {
    await loadTripCore(initialTrip, bootSeq);
  } catch (err) {
    console.error('[Eurotour] Core data load failed:', err);
    showToast('Не удалось загрузить данные маршрута — проверьте сеть и обновите страницу', 8000);
    return;
  }

  try {
    initMap();
  } catch (err) {
    console.error('[Eurotour] Map init failed:', err);
    showToast('Не удалось инициализировать карту — обновите страницу', 8000);
    return;
  }
  applyTheme();

  addEventListener('themechange', () => {
    applyTheme();
    if (!isSingleBase() && S.LEGM === D.B.length) renderEndLeg(false);
    else render(false);
  });

  const themeBtn = $('#themeBtn');
  if (themeBtn) {
    themeBtn.onclick = () => {
      if (window.__thm) window.__thm.set(DARK() ? 'light' : 'dark');
    };
  }

  const fitBtn = $('#fitBtn');
  if (fitBtn) fitBtn.onclick = () => goCard(0);

  const vpBtn = $('#vpBtn');
  if (vpBtn) vpBtn.onclick = toggleViewpoints;

  const todayBtn = $('#todayBtn');
  if (todayBtn) {
    todayBtn.onclick = () => {
      const at = S.ACTIVE_TODAY_TRIP;
      const dk = S.ACTIVE_TODAY_KEY;
      if (!at || !dk) return;
      if (S.TRIP && S.TRIP.id === at.id) {
        if (D.DAYPLAN[dk]) selectDay(dk);
      } else {
        switchTrip(at.id, { dayKey: dk, anim: true, userInitiated: true });
      }
    };
  }

  initTripCarousel();
  initStrip();
  initCards();
  initSheetEvents();
  initGps();
  initOffline();
  initInteractions();
  initResizeSync();

  if (TODAY && D.DAYPLAN[TODAY]) {
    if (isSingleBase()) {
      selectDay(TODAY, false);
    } else {
      const ti = D.B.map((b, i) => (b.days.some(d => d.d === TODAY) ? i : -1))
        .filter(i => i >= 0)
        .pop();
      if (ti >= 0) focus(ti + 1, false);
      selectDay(TODAY, false);
    }
  } else {
    focus(0, false);
  }
  syncVpBtn(false);

  // Handle manifest / deep-link shortcuts (?go=today, ?go=book)
  const go = new URLSearchParams(location.search).get('go');
  if (go) {
    setTimeout(() => {
      try {
        if (go === 'today' && S.ACTIVE_TODAY_TRIP && S.ACTIVE_TODAY_KEY) {
          if (S.TRIP && S.TRIP.id === S.ACTIVE_TODAY_TRIP.id) {
            if (D.DAYPLAN[S.ACTIVE_TODAY_KEY]) selectDay(S.ACTIVE_TODAY_KEY);
          } else {
            switchTrip(S.ACTIVE_TODAY_TRIP.id, { dayKey: S.ACTIVE_TODAY_KEY, anim: true });
          }
        }
        if (go === 'book') openGuide('bk');
        history.replaceState(null, '', location.pathname);
      } catch (x) {}
    }, 150);
  }

  // Kick off background lazy preloads AFTER first map paint (basemap.json loads ONLY if offline/tileerror)
  requestAnimationFrame(() => {
    setTimeout(() => {
      if (bootSeq === getTripSeq()) kickLazyPreloads(initialTrip, bootSeq);
    }, 0);
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
