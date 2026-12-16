// Eurotour · ES-module entry point, boot sequence, Android back bridge & global UX handlers

import { S, $, DARK, WIDE, RM, TD0, TODAY, showToast } from './state.js';
import { D, loadCoreData, ensurePlacesExtra, ensureViewpoints, ensureGuide } from './data.js';
import {
  initMap,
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
import { openGuide, closeSheet, initSheetEvents } from './ui-sheet.js';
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
import { initOffline } from './offline.js';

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
// Priority: #sheet -> #pop -> DAY -> LEGM -> cur > 0 -> 0 (allow exit)
function eurotourBack() {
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
    exitDay(D.DAYPLAN[S.DAY].b + 1);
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

function initInteractions() {
  // Subtle haptics on interactive taps
  const HAPTIC_SEL = 'button,.btn,.dy,.sg,.pl,.x,.tabs button,a,.card2';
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
      if (S.DAY) {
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
        if (!S.DAY && !S.LEGM && crossed) {
          toCard(S.cur, false);
          requestAnimationFrame(() => toCard(S.cur, false));
        }
        refreshPopMetrics();
        placePop();
      } else if (crossed) {
        if (S.DAY) {
          selectDay(S.DAY, false);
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

async function boot() {
  try {
    await loadCoreData();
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
    if (S.LEGM === D.B.length) renderEndLeg(false);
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

  if (TD0 && D.DAYPLAN[TD0]) {
    const todayBtn = $('#todayBtn');
    if (todayBtn) {
      todayBtn.hidden = false;
      todayBtn.onclick = () => selectDay(TD0);
    }
  }

  initStrip();
  initCards();
  initSheetEvents();
  initGps();
  initOffline();
  initInteractions();
  initResizeSync();

  layout();

  const ti = TODAY
    ? D.B.map((b, i) => (b.days.some(d => d.d === TODAY) ? i : -1))
        .filter(i => i >= 0)
        .pop()
    : -1;
  if (ti >= 0 && D.DAYPLAN[TODAY]) {
    focus(ti + 1, false);
    selectDay(TODAY, false);
  } else {
    focus(0, false);
  }
  syncVpBtn();

  // Handle manifest / deep-link shortcuts (?go=today, ?go=book)
  const go = new URLSearchParams(location.search).get('go');
  if (go) {
    setTimeout(() => {
      try {
        const k = TODAY && D.DAYPLAN[TODAY] ? TODAY : null;
        if (go === 'today' && k) selectDay(k);
        if (go === 'book') openGuide('bk');
        history.replaceState(null, '', location.pathname);
      } catch (x) {}
    }, 150);
  }

  // Kick off background lazy preloads AFTER first map paint (basemap.json loads ONLY if offline/tileerror)
  requestAnimationFrame(() => {
    setTimeout(() => {
      ensureViewpoints()
        .then(() => renderViewpoints())
        .catch(() => {});
      ensurePlacesExtra().catch(() => {});
      ensureGuide().catch(() => {});
      initWeather();
    }, 0);
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
