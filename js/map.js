// Eurotour · Leaflet map, lazy offline basemap, route rendering, viewpoints & popovers

import { S, $, DARK, CAS, CC, WIDE, RM, esc, escH, escAttr, lsSet, isPast } from './state.js';
import { svgI } from './icons.js';
import { hv, rtSegs, daySegs, dayPts, segCountrySlices, trimEnds, sliceTrim } from './geo.js';
import {
  D,
  isSingleBase,
  getTripSeq,
  ensureBasemap,
  ensurePlacesExtra,
  ctB,
  ctP,
  ctOfPlace,
  ccForCoord,
  nm,
  stopsOf,
  ownB,
  liftLabel,
  gm,
  siteHost,
  gSearchU,
  gDirU,
  getParkData,
  renderTicket,
  renderTicketObj,
  renderParkBox,
  vpMapUrl,
  vpParkUrl,
  vpParkObj
} from './data.js';
import { schedDeclutter, cancelDeclutter } from './declutter.js';

const DIR_MAP = { l: 'left', r: 'right', t: 'top', b: 'bottom' };
const ZI = 12;
const PARK_DEDUP_KM = 0.12;
const XFER_HUB_KM = 0.06;
const BASE_GAP_X = 6;
const BASE_GAP_Y = 4;
const ANIM_DUR = 0.36;
const HUB_ICONS = new Set(['trn', 'car', 'bus', 'pln', 'cbl', 'boat', 'shp']);
const BOAT_COL = () => (DARK() ? '#58c4dc' : '#0e7490');

let _drwId = 0;
let _drwOff = null;
let _popSeq = 0;
let _dotClickSeq = 0;
let _popW = 0;
let _popH = 0;
let _lastPopX = null;
let _lastPopY = null;
let _mcRect = null;
let _placePopRaf = 0;
let _popZoomAnim = false;
let _suppressFlyForPop = false;
let _pendingPrev = null;
let _lastTrimZoom = null;
let _lastTopH = null;
let _lastCardsH = null;
let _lastEqKey = '';

// Persistent background route canvas group for Day & End-Leg views
let _bgRouteGrp = null;
let _bgRouteLines = null;
let _bgRouteColor = null;

// Lazy offline vector basemap state
let _baseGrp = null;
let _baseLayers = null;
let _baseLoading = false;
let _baseWantVis = false;

function patchLeaflet() {
  if (!window.L || L.Tooltip.prototype._etPatched) return;
  L.Tooltip.prototype._etPatched = true;

  const origUpdateContent = L.Tooltip.prototype._updateContent;
  L.Tooltip.prototype._updateContent = function () {
    this._w = 0;
    this._h = 0;
    return origUpdateContent.call(this);
  };

  L.Tooltip.prototype._setPosition = function (pos) {
    const map = this._map;
    const container = this._container;
    if (!map || !container) return;
    let dir = this.options.direction;
    let w = this._w;
    let h = this._h;
    if (!w || !h) {
      w = container.offsetWidth;
      h = container.offsetHeight;
      if (w > 0 && h > 0) {
        this._w = w;
        this._h = h;
      }
    }
    const offset = L.point(this.options.offset);
    const anchor = this._getAnchor();
    let subX;
    let subY;
    if (dir === 'top') {
      subX = w / 2;
      subY = h;
    } else if (dir === 'bottom') {
      subX = w / 2;
      subY = 0;
    } else {
      subY = h / 2;
      if (dir === 'center') {
        subX = w / 2;
      } else if (dir === 'right') {
        subX = 0;
      } else if (dir === 'left') {
        subX = w;
      } else {
        const centerPoint = map.latLngToContainerPoint(map.getCenter());
        const tooltipPoint = map.layerPointToContainerPoint(pos);
        if (tooltipPoint.x < centerPoint.x) {
          dir = 'right';
          subX = 0;
        } else {
          dir = 'left';
          subX = w + 2 * (offset.x + anchor.x);
        }
      }
    }
    const nextPos = pos.subtract(L.point(subX, subY, true)).add(offset).add(anchor);
    if (this._dir !== dir) {
      if (this._dir) container.classList.remove('leaflet-tooltip-' + this._dir);
      container.classList.add('leaflet-tooltip-' + dir);
      this._dir = dir;
    }
    L.DomUtil.setPosition(container, nextPos);
  };

  const origOnZoomEnd = L.Map.prototype._onZoomTransitionEnd;
  L.Map.prototype._animateZoom = function (center, zoom, startAnim, noUpdate) {
    if (this._mapPane) {
      if (startAnim) {
        this._animatingZoom = true;
        this._animateToCenter = center;
        this._animateToZoom = zoom;
        L.DomUtil.addClass(this._mapPane, 'leaflet-zoom-anim');
      }
      this.fire('zoomanim', { center, zoom, noUpdate });
      if (!this._tempFireZoomEvent) {
        this._tempFireZoomEvent = this._zoom !== this._animateToZoom;
      }
      this._move(this._animateToCenter, this._animateToZoom, undefined, true);
      clearTimeout(this._zoomEndTimer);
      this._zoomEndTimer = setTimeout(
        L.Util.bind(this._onZoomTransitionEnd, this),
        RM() ? 40 : 420
      );
    }
  };
  L.Map.prototype._onZoomTransitionEnd = function () {
    clearTimeout(this._zoomEndTimer);
    this._zoomEndTimer = null;
    return origOnZoomEnd.call(this);
  };
}

function stopMapAnim(map) {
  if (!map) return;
  map.stop();
  if (map._animatingZoom && typeof map._onZoomTransitionEnd === 'function') {
    map._onZoomTransitionEnd();
  }
}

function showBgRoutes(map) {
  if (!map || !S.rdStatic) return;
  if (!_bgRouteGrp) {
    _bgRouteGrp = L.layerGroup();
    _bgRouteLines = [];
    D.B.forEach(b =>
      rtSegs(b.route).forEach(sg => {
        const pl = L.polyline(sg.p, {
          renderer: S.rdStatic,
          color: S.GREY4,
          weight: 2.5,
          opacity: 0.7,
          interactive: false
        }).addTo(_bgRouteGrp);
        _bgRouteLines.push(pl);
      })
    );
    _bgRouteColor = S.GREY4;
  } else if (_bgRouteColor !== S.GREY4) {
    _bgRouteColor = S.GREY4;
    _bgRouteLines.forEach(pl => pl.setStyle({ color: S.GREY4 }));
  }
  if (!map.hasLayer(_bgRouteGrp)) _bgRouteGrp.addTo(map);
}

function hideBgRoutes(map) {
  if (_bgRouteGrp && map && map.hasLayer(_bgRouteGrp)) {
    map.removeLayer(_bgRouteGrp);
  }
}

export function resetMapForTrip() {
  if (_drwOff) {
    _drwOff();
    _drwOff = null;
  }
  ++_drwId;
  stopMapAnim(S.map);
  cancelDeclutter();
  hidePop();
  hideBgRoutes(S.map);
  _bgRouteGrp = null;
  _bgRouteLines = null;
  _bgRouteColor = null;
  if (S.lyrRoute) S.lyrRoute.clearLayers();
  if (S.lyrSights) S.lyrSights.clearLayers();
  if (S.lyrBases) S.lyrBases.clearLayers();
  if (S.lyrView) S.lyrView.clearLayers();
  S.BT = [];
  S.TRIMS = [];
  _lastTrimZoom = null;
  _lastEqKey = '';
}

export function trimSegGroup(t) {
  const map = S.map;
  if (!map) return;
  const raw = t.raw;
  const tr = trimEnds(map, raw, map.getZoom(), t.ts || 0, t.te || 0);
  const cp = sliceTrim(raw, 0, raw.length - 1, tr);
  const u = cp.length >= 2 ? cp : raw;
  if (t.cas) t.cas.setLatLngs(u);
  if (t.subs) t.subs.forEach(s => s.pl.setLatLngs(sliceTrim(raw, s.a, s.b, tr)));
  if (t.ov) t.ov.setLatLngs(u);
  if (t.pls) t.pls.forEach(pl => pl.setLatLngs(u));
}

export function retrimRoutes(force = false) {
  const map = S.map;
  if (!map || !S.TRIMS.length) return;
  const z = map.getZoom();
  if (!force && _lastTrimZoom === z) return;
  _lastTrimZoom = z;
  S.TRIMS.forEach(trimSegGroup);
}

export function DRAW(cs, fs, anim = true, ov = null) {
  const map = S.map;
  if (!map) return;
  if (_drwOff) {
    _drwOff();
    _drwOff = null;
  }
  if (typeof fs === 'boolean') {
    anim = fs;
    fs = null;
  }
  if (!fs && Array.isArray(cs) && cs.length > 1) {
    fs = cs.slice(1);
    cs = cs.slice(0, 1);
  }
  cs = (cs || []).filter(p => p && p._path);
  fs = (fs || []).filter(p => p && p._path);
  ov = (ov || []).filter(p => p && p._path);
  const all = [...cs, ...fs, ...ov];
  const id = ++_drwId;
  if (!all.length) return;
  if (!anim || !S.FLY_ANIM || RM()) {
    retrimRoutes();
    all.forEach(p => p._path.classList.remove('drw-h'));
    return;
  }
  let done = 0;
  let tm1 = null;
  let tm2 = null;
  const finTms = [];
  const cleanup = () => {
    clearTimeout(tm1);
    clearTimeout(tm2);
    finTms.forEach(clearTimeout);
    map.off('moveend', onMove);
    map.off('zoomstart', finishNow);
  };
  const finishNow = () => {
    all.forEach(p => {
      const e = p._path;
      if (!e) return;
      e.style.transition = '';
      e.style.strokeDasharray = '';
      e.style.strokeDashoffset = '';
      e.classList.remove('drw-h');
    });
    cleanup();
  };
  const run = () => {
    if (done || id !== _drwId) return;
    done = 1;
    clearTimeout(tm2);
    map.off('moveend', onMove);
    retrimRoutes();
    requestAnimationFrame(() => {
      if (id !== _drwId) return;
      const Ec = cs.map(p => p._path).filter(e => e && e.isConnected);
      const Ef = fs.map(p => p._path).filter(e => e && e.isConnected);
      if (!Ec.length && !Ef.length) return;
      const D_MS = 740;
      const jobs = [];
      const zeroEls = [];
      const prepSeq = E => {
        if (!E.length) return;
        const lens = E.map(e => e.getTotalLength());
        const nz = [];
        E.forEach((e, i) => {
          if (lens[i] > 0.5) nz.push({ e, n: lens[i] + 2 });
          else zeroEls.push(e);
        });
        if (!nz.length) return;
        if (nz.length === 1) {
          jobs.push({ e: nz[0].e, n: nz[0].n, del: 0, dur: D_MS, ease: 'cubic-bezier(.25,.1,.25,1)' });
          return;
        }
        const T = nz.reduce((a, v) => a + v.n, 0) || 1;
        let c = 0;
        nz.forEach(item => {
          jobs.push({
            e: item.e,
            n: item.n,
            del: Math.round((D_MS * c) / T),
            dur: Math.max(1, Math.round((D_MS * item.n) / T)),
            ease: 'linear'
          });
          c += item.n;
        });
      };
      prepSeq(Ec);
      prepSeq(Ef);
      zeroEls.forEach(e => e.classList.remove('drw-h'));
      if (jobs.length) {
        // Batch all initial stroke writes, force ONE reflow, then reveal & start transitions
        jobs.forEach(({ e, n }) => {
          e.style.transition = 'none';
          e.style.strokeDasharray = n + ' ' + n;
          e.style.strokeDashoffset = n;
        });
        jobs[0].e.getBoundingClientRect();
        jobs.forEach(({ e }) => e.classList.remove('drw-h'));
        requestAnimationFrame(() => {
          if (id !== _drwId) return;
          jobs.forEach(({ e, del, dur, ease }) => {
            e.style.transition = `stroke-dashoffset ${dur}ms ${ease} ${del}ms`;
            e.style.strokeDashoffset = '0';
          });
        });
        let maxEnd = 0;
        jobs.forEach(({ del, dur }) => {
          if (del + dur > maxEnd) maxEnd = del + dur;
        });
        finTms.push(
          setTimeout(() => {
            jobs.forEach(({ e }) => {
              if (e.isConnected) {
                e.style.transition = '';
                e.style.strokeDasharray = '';
                e.style.strokeDashoffset = '';
              }
            });
          }, maxEnd + 120)
        );
      }
      if (ov.length) {
        const Eo = ov.map(p => p._path).filter(e => e && e.isConnected);
        finTms.push(
          setTimeout(() => {
            Eo.forEach(e => e.isConnected && e.classList.remove('drw-h'));
          }, D_MS + 40)
        );
      }
      map.once('zoomstart', finishNow);
    });
  };
  const onMove = () => run();
  _drwOff = cleanup;
  tm1 = setTimeout(() => {
    if (id !== _drwId) return;
    map.once('moveend', onMove);
    tm2 = setTimeout(run, 650);
  }, 20);
}

function paintBaseLayers() {
  const map = S.map;
  if (!map) return;
  const d = DARK();
  map.getContainer().style.background = d ? '#1b2024' : '#dde2e5';
  if (!_baseLayers) return;
  _baseLayers.Ld.forEach(p =>
    p.setStyle({ color: d ? '#3d3835' : '#c9c5c4', fillColor: d ? '#262220' : '#f3f2f2' })
  );
  _baseLayers.Lk.forEach(p => p.setStyle({ fillColor: d ? '#1b2024' : '#dde2e5' }));
  _baseLayers.Rv.forEach(p => p.setStyle({ color: d ? '#2a3439' : '#c3ccd2' }));
}

async function ensureBasemapBuilt() {
  if (_baseGrp || _baseLoading) return;
  _baseLoading = true;
  try {
    const BM = await ensureBasemap();
    const map = S.map;
    if (!BM || !map) return;
    if (!map.getPane('base')) {
      map.createPane('base');
      map.getPane('base').style.zIndex = 150;
    }
    const rd = L.canvas({ pane: 'base', padding: 0.1 });
    const o = { pane: 'base', renderer: rd, interactive: false };
    _baseGrp = L.layerGroup();
    const Ld = (BM.land || []).map(p => L.polygon(p, { ...o, weight: 1, fillOpacity: 1 }).addTo(_baseGrp));
    const Lk = (BM.lakes || []).map(p => L.polygon(p, { ...o, stroke: false, fillOpacity: 1 }).addTo(_baseGrp));
    const Rv = (BM.rivers || []).map(([l, r]) =>
      L.polyline(l, { ...o, weight: r <= 5 ? 2 : 1.3 }).addTo(_baseGrp)
    );
    _baseLayers = { Ld, Lk, Rv };
    paintBaseLayers();
    if (_baseWantVis && !map.hasLayer(_baseGrp)) _baseGrp.addTo(map);
  } catch (e) {
    // Offline basemap unavailable — silent fallback to container background
  } finally {
    _baseLoading = false;
  }
}

function setBaseVis(on) {
  _baseWantVis = !!on;
  const map = S.map;
  if (!map) return;
  if (on) {
    if (_baseGrp) {
      if (!map.hasLayer(_baseGrp)) _baseGrp.addTo(map);
    } else {
      ensureBasemapBuilt();
    }
  } else if (_baseGrp && map.hasLayer(_baseGrp)) {
    map.removeLayer(_baseGrp);
  }
}

export function initMap() {
  patchLeaflet();
  const map = L.map('map', {
    zoomControl: false,
    zoomSnap: 0.5,
    zoomDelta: 0.5,
    zoomAnimationThreshold: 12,
    wheelPxPerZoomLevel: 100,
    wheelDebounceTime: 60
  }).setView([47.4, 11.2], 5.5);

  S.map = map;
  S.rdStatic = L.canvas({ padding: 0.25 });
  S.paintBase = paintBaseLayers;
  S.setBaseVis = setBaseVis;
  paintBaseLayers();

  try {
    map.attributionControl && map.attributionControl.setPrefix(false);
  } catch (e) {}

  // Tile providers with automatic fallback & lazy offline vector basemap
  const P = [
    ['https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap', maxZoom: 19 }, 'osm'],
    ['https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png', { subdomains: 'abc', attribution: '© OSM France', maxZoom: 19 }, 'osmfr'],
    ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', { attribution: '© Esri Topo', maxZoom: 18 }, 'etopo']
  ];
  let k = 0;
  let tl = null;
  let wd = null;

  const use = i => {
    clearTimeout(wd);
    if (tl) map.removeLayer(tl);
    k = i;
    const q = P[i];
    if (!q) return;
    document.documentElement.classList.toggle('inv-tiles', DARK());
    let err = 0;
    let ok = 0;
    const curTl = L.tileLayer(q[0], {
      ...q[1],
      crossOrigin: 'anonymous',
      keepBuffer: 2,
      updateWhenIdle: true,
      updateWhenZooming: false,
      errorTileUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='
    });
    tl = curTl;
    curTl
      .on('tileload', e => {
        if (tl !== curTl) return;
        const src = e && e.tile && (e.tile.getAttribute('src') || e.tile.src || '');
        if (/^data:/i.test(src)) return;
        ok++;
        clearTimeout(wd);
        if (ok >= 4) setBaseVis(false);
      })
      .on('load', () => {
        if (tl !== curTl) return;
        if (ok > 0) {
          setBaseVis(false);
        } else if (err > 0) {
          if (k < P.length - 1 && navigator.onLine) use(k + 1);
          else setBaseVis(true);
        }
      })
      .on('tileerror', () => {
        if (tl !== curTl) return;
        err++;
        if (err >= 3 && err > ok * 2) {
          if (k < P.length - 1 && navigator.onLine !== false) use(k + 1);
          else if (ok === 0) setBaseVis(true);
        }
      });
    curTl.addTo(map);
    wd = setTimeout(() => {
      if (tl !== curTl) return;
      if (ok === 0) {
        if (k < P.length - 1 && navigator.onLine) use(k + 1);
        else setBaseVis(true);
      }
    }, 6500);
  };

  S.setTiles = () => {
    document.documentElement.classList.toggle('inv-tiles', DARK());
    if (!tl) use(0);
  };
  S.curTile = () => {
    const q = P[k] || P[0];
    return { url: q[0], st: q[2], sd: (q[1] && q[1].subdomains) || 'abc' };
  };

  if (navigator.onLine === false) setBaseVis(true);
  S.setTiles();

  S.lyrRoute = L.layerGroup().addTo(map);
  S.lyrSights = L.layerGroup().addTo(map);
  S.lyrBases = L.layerGroup().addTo(map);
  S.lyrView = L.layerGroup();

  const zIco = () => {
    const c = map.getContainer();
    const z = map.getZoom();
    const on12 = z >= ZI;
    const on13 = z >= 13;
    const on14 = z >= 14;
    if (c.classList.contains('zi') !== on12) c.classList.toggle('zi', on12);
    if (c.classList.contains('z13') !== on13) c.classList.toggle('z13', on13);
    if (c.classList.contains('z14') !== on14) c.classList.toggle('z14', on14);
  };

  let movingTimer = null;
  const startMoving = () => {
    clearTimeout(movingTimer);
    movingTimer = null;
    cancelDeclutter();
    if (!document.body.classList.contains('map-moving')) {
      document.body.classList.add('map-moving');
    }
  };
  const endMoving = () => {
    clearTimeout(movingTimer);
    movingTimer = setTimeout(() => {
      movingTimer = null;
      document.body.classList.remove('map-moving');
    }, 100);
  };

  map.on('zoomstart movestart', startMoving);
  map.on('zoomend moveend', endMoving);
  map.on('zoomend', () => {
    retrimRoutes();
    zIco();
  });
  map.on('moveend', () => {
    if (_popZoomAnim) {
      _popZoomAnim = false;
      if (WIDE() && S.POPLL) placePop();
    }
    schedDeclutter(40);
  });
  map.on('move zoom', schedPlacePop);
  map.on('click', closePop);
  zIco();

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready
      .then(() => {
        map.eachLayer(l => {
          if (l instanceof L.Tooltip) {
            l._w = 0;
            l._h = 0;
            if (l._map) l._updatePosition();
          }
        });
        schedDeclutter(0);
      })
      .catch(() => {});
  }
  return map;
}

// Layout measurement helpers
export function eqH() {
  const c = $('#cards');
  if (!c) return;
  let off = true;
  try {
    off = WIDE() || (!isSingleBase() && (!!S.DAY || !!S.LEGM));
  } catch (e) {}
  if (off) {
    if (_lastEqKey) {
      c.style.removeProperty('--eqH');
      _lastEqKey = '';
    }
    return;
  }
  const ks = [...c.children];
  if (ks.length < 2) {
    if (_lastEqKey) {
      c.style.removeProperty('--eqH');
      _lastEqKey = '';
    }
    return;
  }
  const tid = (S.TRIP && S.TRIP.id) || '';
  const key = tid + ':' + innerWidth + ':' + ks.length;
  if (key === _lastEqKey) return;
  c.style.removeProperty('--eqH');
  c.style.setProperty('--eqH', Math.max(...ks.map(x => x.offsetHeight)) + 'px');
  _lastEqKey = key;
}

export function curCardH() {
  const c = $('#cards');
  if (!c) return 0;
  try {
    const el =
      !isSingleBase() && (S.DAY || S.LEGM)
        ? c.firstElementChild
        : c.querySelector('.card2.cur') || c.firstElementChild;
    if (!el) return c.offsetHeight;
    const cs = getComputedStyle(c);
    return el.offsetHeight + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  } catch (e) {
    return c.offsetHeight;
  }
}

export function layout() {
  eqH();
  const w = WIDE();
  const topEl = $('#top');
  const oh = topEl ? topEl.offsetHeight : 0;
  S.SW = w ? (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sw')) || 400) + 20 : 0;
  if (!oh) return;
  const th = oh + 10;
  const cardsH = w ? 0 : curCardH();
  const mcRect = S.map ? S.map.getContainer().getBoundingClientRect() : null;

  S.topH = w ? 0 : th;
  S.cardsH = cardsH;
  if (mcRect) _mcRect = mcRect;
  if (_lastTopH !== th) {
    _lastTopH = th;
    document.documentElement.style.setProperty('--topH', th + 'px');
    document.documentElement.style.setProperty('--topInnerH', oh + 'px');
  }
  if (_lastCardsH !== cardsH) {
    _lastCardsH = cardsH;
    document.documentElement.style.setProperty('--cardsH', cardsH + 'px');
  }
}

export function fly(bb, mz, anim) {
  const map = S.map;
  if (!map || !bb || !bb.isValid()) return;
  layout();
  const o = {
    paddingTopLeft: [(S.SW ? 28 : 44) + S.SW, S.topH + 30],
    paddingBottomRight: [28, S.cardsH + 20],
    maxZoom: mz
  };
  if (_suppressFlyForPop) {
    const cz =
      typeof map._getBoundsCenterZoom === 'function'
        ? map._getBoundsCenterZoom(bb, o)
        : { center: bb.getCenter(), zoom: Math.min(mz || 14, map.getBoundsZoom(bb, false)) };
    _pendingPrev = { c: cz.center, z: cz.zoom };
    return;
  }
  stopMapAnim(map);
  if (!anim || RM()) {
    map.fitBounds(bb, { ...o, animate: false });
    return;
  }
  map.fitBounds(bb, { ...o, animate: true, duration: ANIM_DUR });
}

// Viewpoints layer
export function vpItemsForView() {
  const VP = D.VIEWPOINTS;
  if (!VP) return [];
  if (S.DAY) return (VP[S.DAY] || []).map(v => ({ v, d: S.DAY, ids: [v.id] }));
  if (S.cur > 0 && S.LEG) {
    const b = D.B[S.cur - 1];
    const dk = b && b.days[0] && b.days[0].d;
    return (VP[dk] || []).map(v => ({ v, d: dk, ids: [v.id] }));
  }
  const raw = [];
  if (S.cur > 0) {
    const b = D.B[S.cur - 1];
    if (b) b.days.forEach(dy => (VP[dy.d] || []).forEach(v => raw.push({ v, d: dy.d })));
  } else {
    Object.entries(VP).forEach(([d, a]) => (a || []).forEach(v => raw.push({ v, d })));
  }
  const out = [];
  raw.forEach(x => {
    const dup = out.find(o => hv(o.v.ll, x.v.ll) < 0.15);
    if (dup) {
      dup.ids.push(x.v.id);
      if (x.v.t === 'quick' && dup.v.t !== 'quick') dup.v = x.v;
    } else {
      out.push({ v: x.v, d: x.d, ids: [x.v.id] });
    }
  });
  return out;
}

export function renderViewpoints() {
  if (!S.lyrView || !S.map) return;
  S.lyrView.clearLayers();
  if (!S.VP_ON) return;
  if (!S.map.hasLayer(S.lyrView)) S.lyrView.addTo(S.map);
  const isMini = !S.DAY && S.cur === 0;
  vpItemsForView().forEach(({ v, d, ids }) => {
    const cc =
      v.cc ||
      (S.DAY
        ? ctB(D.DAYPLAN[S.DAY].b)
        : S.cur > 0
          ? ctB(Math.min(S.cur - 1, Math.max(0, D.B.length - 1)))
          : (S.TRIP && S.TRIP.cc) || 'it');
    const cls = 'vp ' + (v.t === 'quick' ? 'quick' : 'opt') + (isMini ? ' mini' : '');
    const sz = isMini ? 13 : 24;
    const html = isMini
      ? `<div class="${cls}" data-vp="${ids.join(',')}" style="--cc:var(--c-${cc})" title="${esc(v.n)}"></div>`
      : `<div class="${cls}" data-vp="${ids.join(',')}" style="--cc:var(--c-${cc})" title="${esc(v.n)}">${svgI('cam', '')}</div>`;
    const m = L.marker(v.ll, {
      icon: L.divIcon({ className: '', html, iconSize: [sz, sz], iconAnchor: [sz / 2, sz / 2] }),
      zIndexOffset: isMini ? 350 : v.t === 'quick' ? 480 : 440
    }).addTo(S.lyrView);
    m.on('click', e => {
      L.DomEvent.stop(e);
      showPop({ vp: 1, v, d, ll: v.ll, n: v.n });
    });
  });
}

export function syncVpBtn(render = true) {
  const b = $('#vpBtn');
  if (b) {
    b.classList.toggle('on', S.VP_ON);
    b.setAttribute('aria-pressed', String(S.VP_ON));
    b.title = S.VP_ON ? 'Скрыть фототочки на карте' : 'Показать фототочки на карте';
  }
  if (S.VP_ON) {
    if (S.map && S.lyrView && !S.map.hasLayer(S.lyrView)) S.lyrView.addTo(S.map);
  } else {
    if (S.map && S.lyrView && S.map.hasLayer(S.lyrView)) S.map.removeLayer(S.lyrView);
    const p = $('#pop');
    if (p && p.dataset.vp === '1') hidePop();
  }
  if (render) renderViewpoints();
}

export function toggleViewpoints() {
  S.VP_ON = !S.VP_ON;
  lsSet('eurotour_vp', S.VP_ON ? '1' : '0');
  syncVpBtn();
}

export function selVp(id) {
  document.querySelectorAll('.vp.sel').forEach(e => e.classList.remove('sel'));
  if (id) {
    document.querySelectorAll('.vp[data-vp]').forEach(e => {
      if ((e.dataset.vp || '').split(',').includes(id)) e.classList.add('sel');
    });
  }
}

export function selDn(k) {
  document.querySelectorAll('.dn.sel,.xf.sel,.sm.sel').forEach(e => e.classList.remove('sel'));
  selVp(null);
  if (k != null) {
    const e = document.querySelector(`.dn[data-i="${k}"],.xf[data-i="${k}"],.sm[data-i="${k}"]`);
    if (e) e.classList.add('sel');
  }
}

// Unified route segment renderer supporting car, rail, metro, bus & xfer kinds
function addStyledSeg(sg, fallbackCc, { lyrRoute, rOpt, on, hi, past, cls, casL, fgL, ovL }) {
  const kind = sg.kind || '';
  if (kind === 'xfer') {
    const xOpt = S.rdStatic ? { renderer: S.rdStatic } : rOpt;
    const pw = hi
      ? L.polyline(sg.p, {
          ...xOpt,
          color: CAS(),
          weight: on ? 6.5 : 4.5,
          opacity: 0.9,
          interactive: false,
          lineJoin: 'round',
          lineCap: 'round'
        }).addTo(lyrRoute)
      : null;
    const subs =
      hi && !past
        ? segCountrySlices(sg, fallbackCc).map(s => ({
            a: s.a,
            b: s.b,
            pl: L.polyline(s.p, {
              ...xOpt,
              color: CC(s.c),
              weight: on ? 3 : 2.2,
              dashArray: '3 6',
              interactive: false,
              lineJoin: 'round',
              lineCap: 'round'
            }).addTo(lyrRoute)
          }))
        : [
            {
              a: 0,
              b: sg.p.length - 1,
              pl: L.polyline(sg.p, {
                ...xOpt,
                color: S.GREY,
                weight: on ? 3 : 2,
                dashArray: '3 6',
                opacity: hi ? 0.65 : 0.75,
                interactive: false,
                lineJoin: 'round',
                lineCap: 'round'
              }).addTo(lyrRoute)
            }
          ];
    if (on && (sg.ts || sg.te)) {
      S.TRIMS.push({ raw: sg.p, cas: pw, subs, ts: sg.ts ? 11 : 0, te: sg.te ? 11 : 0 });
    }
    return;
  }

  const isMetro = kind === 'metro';
  const isBus = kind === 'bus';
  const casW = on ? (isMetro || isBus ? 9.5 : 10) : 7;
  const fgW = on ? (isMetro ? 4.6 : isBus ? 4.8 : 5.5) : hi ? 3.5 : 3;
  const dash = on && isBus ? '12 4' : null;

  const pw = hi
    ? L.polyline(sg.p, {
        ...rOpt,
        color: CAS(),
        weight: casW,
        interactive: false,
        lineJoin: 'round',
        className: cls
      }).addTo(lyrRoute)
    : null;

  let subs;
  let prs;
  if (hi && !past) {
    subs = segCountrySlices(sg, fallbackCc).map(s => ({
      a: s.a,
      b: s.b,
      pl: L.polyline(s.p, {
        ...rOpt,
        color: CC(s.c),
        weight: fgW,
        dashArray: dash,
        interactive: false,
        lineJoin: 'round',
        className: cls
      }).addTo(lyrRoute)
    }));
    prs = subs.map(s => s.pl);
  } else {
    prs = [
      L.polyline(sg.p, {
        ...rOpt,
        color: S.GREY,
        weight: fgW,
        dashArray: dash,
        opacity: hi ? 0.6 : 0.75,
        interactive: false,
        lineJoin: 'round',
        className: cls
      }).addTo(lyrRoute)
    ];
    subs = prs.map(pl => ({ a: 0, b: sg.p.length - 1, pl }));
  }

  let ov = null;
  if (on && isMetro) {
    ov = L.polyline(sg.p, {
      ...rOpt,
      color: DARK() ? '#1c1917' : '#fff',
      weight: 1.5,
      opacity: 0.75,
      dashArray: '4 5',
      interactive: false,
      lineJoin: 'round',
      className: cls
    }).addTo(lyrRoute);
  }

  if (pw && casL) casL.push(pw);
  if (fgL) fgL.push(...prs);
  if (ov && ovL) ovL.push(ov);
  if (on && (sg.ts || sg.te)) {
    S.TRIMS.push({ raw: sg.p, cas: pw, subs, ov, ts: sg.ts ? 11 : 0, te: sg.te ? 11 : 0 });
  }
}

// Overview / Base / Leg map renderer
export function render(anim = true) {
  if (S.DAY) return renderDay(anim);
  const { lyrRoute, lyrSights, lyrBases, rdStatic } = S;
  hideBgRoutes(S.map);
  lyrRoute.clearLayers();
  lyrSights.clearLayers();
  lyrBases.clearLayers();
  S.BT = [];
  S.TRIMS = [];
  _lastTrimZoom = null;

  if (isSingleBase() && D.B.length) {
    const b0 = D.B[0];
    const cc0 = ctB(0);
    const rOpt = { renderer: rdStatic };
    D.DKEYS.forEach(dk => {
      const segs = daySegs(D.DAYR[dk]);
      const past = isPast(dk);
      segs.forEach(sg => {
        addStyledSeg(sg, cc0, { lyrRoute, rOpt, on: false, hi: true, past, cls: '' });
      });
    });
    (D.WALK || []).forEach(w => {
      if (!w.c || w.c.length < 2) return;
      const wcc = w.cc || cc0;
      const isXfer = w.kind === 'xfer';
      const past = isPast(w.d);
      L.polyline(w.c, {
        ...rOpt,
        color: CAS(),
        weight: isXfer ? 5.5 : 5,
        opacity: isXfer ? 0.85 : 0.72,
        interactive: false,
        lineJoin: 'round',
        lineCap: 'round'
      }).addTo(lyrRoute);
      L.polyline(w.c, {
        ...rOpt,
        color: past ? S.GREY : CC(wcc),
        weight: 2.5,
        dashArray: isXfer ? '3 6' : '0.5 6',
        opacity: past ? 0.6 : 0.9,
        interactive: false,
        lineJoin: 'round',
        lineCap: 'round'
      }).addTo(lyrRoute);
    });
    (D.LIFT || []).forEach(lf => {
      const lcc = lf.cc || cc0;
      const isBoat = lf.kind === 'boat';
      const past = isPast(lf.d);
      const col = past ? S.GREY : isBoat ? BOAT_COL() : CC(lcc);
      L.polyline(lf.c, {
        ...rOpt,
        color: CAS(),
        weight: 5.5,
        opacity: 0.82,
        interactive: false,
        lineJoin: 'round',
        lineCap: 'round'
      }).addTo(lyrRoute);
      L.polyline(lf.c, {
        ...rOpt,
        color: col,
        weight: 2.8,
        dashArray: isBoat ? '6 5 2 5' : '6 5',
        opacity: past ? 0.6 : 0.92,
        interactive: false,
        lineJoin: 'round',
        lineCap: 'round'
      }).addTo(lyrRoute);
    });
    b0.all.forEach((s, j) => {
      const ll = [s[1], s[2]];
      const m = L.circleMarker(ll, {
        renderer: rdStatic,
        radius: 5,
        color: CAS(),
        weight: 1.5,
        fillColor: CC(ctP(s, 0)),
        fillOpacity: 1
      }).addTo(lyrSights);
      m.on('click', e => {
        L.DomEvent.stop(e);
        showPop(0, j);
      });
    });
    const hh = 32;
    const mBase = L.marker(b0.ll, {
      icon: L.divIcon({
        className: '',
        html: `<div class="bm on" style="width:${hh}px;height:${hh}px;--cc:var(--c-${cc0})">${svgI('bed', '')}</div>`,
        iconSize: [hh, hh],
        iconAnchor: [hh / 2, hh / 2]
      }),
      zIndexOffset: 2000
    }).addTo(lyrBases);
    const d0 = DIR_MAP[b0.lab] || 'right';
    const o0 =
      d0 === 'left'
        ? [-hh / 2 - BASE_GAP_X, 0]
        : d0 === 'right'
          ? [hh / 2 + BASE_GAP_X, 0]
          : d0 === 'top'
            ? [0, -hh / 2 - BASE_GAP_Y]
            : [0, hh / 2 + BASE_GAP_Y];
    mBase.bindTooltip(String(b0.n).split(' · ')[0], {
      permanent: true,
      direction: d0,
      offset: o0,
      className: 'lb lbase on'
    });
    S.BT.push({ m: mBase, d: d0, w: hh, hh });
    mBase.on('click', e => {
      L.DomEvent.stop(e);
      S.actions.openHome && S.actions.openHome();
    });
    renderViewpoints();
    if (!anim || RM()) schedDeclutter(0);
    return;
  }

  const act = S.cur > 0 ? D.B[S.cur - 1] : null;
  const mergedEnIdx = new Set();

  [...D.B]
    .sort((a, b) => (a === act) - (b === act))
    .forEach(b => {
      const li = D.B.indexOf(b);
      const segs = rtSegs(b.route);
      if (!segs.length) return;
      const on = act === b && S.LEG;
      const hi = on || !act;
      const past = isPast(b.days[0].d);
      const cls = on ? 'drw-h' : '';
      const casL = [];
      const fgL = [];
      const ovL = [];
      const rOpt = on ? {} : { renderer: rdStatic };

      segs.forEach(sg => {
        addStyledSeg(sg, ctB(li), { lyrRoute, rOpt, on, hi, past, cls, casL, fgL, ovL });
      });

      if (on) {
        DRAW(casL, fgL, anim, ovL);
        const xfs = (!Array.isArray(b.route) && b.route.xf) || [];
        const d0 = b.days[0] && b.days[0].d;
        const dayXfers = (d0 && D.XFER[d0]) || [];
        // Render ALL Leg View transfer rings at zIndexOffset 2200; merge duplicate station .sm hubs <= 60 m
        xfs.forEach(item => {
          const ll = Array.isArray(item) ? [item[0], item[1]] : item.ll;
          if (!ll) return;
          let matchXf = null;
          let bestXfD = 0.35;
          dayXfers.forEach(x => {
            if (!x || !x.ll) return;
            const d = hv(ll, x.ll);
            if (d < bestXfD) {
              bestXfD = d;
              matchXf = x;
            }
          });
          let hubEn = null;
          let bestEnD = XFER_HUB_KM;
          b.en.forEach((s, si) => {
            if (mergedEnIdx.has(si) || !HUB_ICONS.has(s[3] || '')) return;
            const d = hv(ll, [s[1], s[2]]);
            if (d <= bestEnD) {
              bestEnD = d;
              hubEn = { bi: li, si, s, n: s[0] };
            }
          });
          if (hubEn) mergedEnIdx.add(hubEn.si);
          const cc =
            (!Array.isArray(item) && item.cc) ||
            (matchXf && matchXf.cc) ||
            ccForCoord(ll, segs, dayXfers, ctB(li));
          const diAttr = hubEn ? ` data-i="${hubEn.bi}_${hubEn.si}"` : '';
          const m = L.marker(ll, {
            icon: L.divIcon({
              className: '',
              html: `<div class="xf"${diAttr} style="--cc:var(--c-${cc})"></div>`,
              iconSize: [16, 16],
              iconAnchor: [8, 8]
            }),
            zIndexOffset: 2200,
            interactive: true
          }).addTo(lyrSights);
          if (hubEn) {
            m.bindTooltip(nm(hubEn.n), { permanent: true, direction: 'right', offset: [11, 0], className: 'lb ls' });
          }
          if (matchXf || hubEn) {
            m.on('click', e => {
              L.DomEvent.stop(e);
              showPop({
                xf: 1,
                n: 'Пересадка · ' + ((matchXf && matchXf.n) || nm(hubEn.n)),
                ll: (matchXf && matchXf.ll) || ll,
                d: d0 || (hubEn && hubEn.s[4]) || '',
                dr: (matchXf && matchXf.d) || (hubEn && hubEn.s[5]) || 'Пересадочный узел',
                ds: (matchXf && matchXf.ds) || '',
                u: matchXf && matchXf.u,
                hub: hubEn,
                cc
              });
            });
          }
        });
      }

      if (li > 0) {
        segs.forEach(sg =>
          L.polyline(sg.p, {
            renderer: rdStatic,
            color: '#000',
            opacity: 0,
            weight: 22,
            lineJoin: 'round'
          })
            .on('click', e => {
              L.DomEvent.stop(e);
              S.actions.openLeg && S.actions.openLeg(li);
            })
            .addTo(lyrRoute)
        );
      }
    });

  D.B.forEach((b, i) => {
    const on = act === b;
    b.all.forEach((s, j) => {
      if (on && S.LEG && mergedEnIdx.has(j)) return;
      const ll = [s[1], s[2]];
      if (on && (i === 0 || (S.LEG ? j < b.en.length : j >= b.en.length || ownB(s, i)))) {
        if ((j >= b.en.length || i === 0) && !S.LEG) {
          L.polyline([b.ll, ll], {
            renderer: rdStatic,
            color: CC(ctP(s, i)),
            opacity: 0.5,
            weight: 2,
            dashArray: '2 6',
            lineCap: 'round',
            interactive: false
          }).addTo(lyrSights);
        }
        const m = L.marker(ll, {
          icon: L.divIcon({
            className: '',
            html: `<div class="sm" data-i="${i}_${j}" style="--cc:var(--c-${ctP(s, i)})">${svgI(s[3], '')}</div>`,
            iconSize: [28, 28],
            iconAnchor: [14, 14]
          }),
          zIndexOffset: 500
        }).addTo(lyrSights);
        m.bindTooltip(nm(s[0]), { permanent: true, direction: 'right', offset: [12, 0], className: 'lb ls' });
        m.on('click', e => {
          L.DomEvent.stop(e);
          showPop(i, j);
        });
      } else {
        const m = L.circleMarker(ll, {
          renderer: rdStatic,
          radius: 4.5,
          color: CAS(),
          weight: 1.5,
          fillColor: S.GREY,
          fillOpacity: 1
        }).addTo(lyrSights);
        m.on('click', e => {
          L.DomEvent.stop(e);
          const tok = ++_dotClickSeq;
          const isEn = i > 0 && j < b.en.length;
          _pendingPrev = null;
          _suppressFlyForPop = true;
          try {
            S.actions.goCard && S.actions.goCard(i + 1, isEn);
          } finally {
            _suppressFlyForPop = false;
          }
          if (tok === _dotClickSeq) showPop(i, j);
        });
      }
    });
  });

  D.B.forEach((b, i) => {
    const on = act === b;
    const lab = String(i + 1);
    const hh = on ? 32 : 26;
    const w = hh;
    const m = L.marker(b.ll, {
      icon: L.divIcon({
        className: '',
        html: `<div class="bm${on ? ' on' : ''}" style="width:${w}px;height:${hh}px;--cc:var(--c-${ctB(i)})">${lab}</div>`,
        iconSize: [w, hh],
        iconAnchor: [w / 2, hh / 2]
      }),
      zIndexOffset: on ? 2000 : 1000
    }).addTo(lyrBases);
    const d = DIR_MAP[b.lab] || 'right';
    const o =
      d === 'left'
        ? [-w / 2 - BASE_GAP_X, 0]
        : d === 'right'
          ? [w / 2 + BASE_GAP_X, 0]
          : d === 'top'
            ? [0, -hh / 2 - BASE_GAP_Y]
            : [0, hh / 2 + BASE_GAP_Y];
    m.bindTooltip(String(b.n).split(' · ')[0], {
      permanent: true,
      direction: d,
      offset: o,
      className: 'lb lbase' + (on ? ' on' : '')
    });
    S.BT.push({ m, d, w, hh });
    m.on('click', e => {
      L.DomEvent.stop(e);
      S.actions.goCard && S.actions.goCard(i + 1);
    });
  });

  renderViewpoints();
  if (!anim || RM()) schedDeclutter(0);
}

// End-leg (8.02 Budapest -> BUD) dedicated map renderer with full DRAW(), segCountrySlices() & LEGL['8.02']
export function renderEndLeg(anim = true) {
  const { lyrRoute, lyrSights, lyrBases } = S;
  const lastBi = D.B.length - 1;
  const lastBase = D.B[lastBi];
  const cc = ctB(lastBi);
  const dk = '8.02';

  lyrRoute.clearLayers();
  lyrSights.clearLayers();
  lyrBases.clearLayers();
  S.BT = [];
  S.TRIMS = [];
  _lastTrimZoom = null;

  showBgRoutes(S.map);

  const sg8 = daySegs(D.DAYR[dk]);
  const segs = sg8.length ? sg8 : [{ p: [lastBase.ll, D.AIR_OUT], cs: [[cc, 0, 1]], kind: 'bus' }];
  const casL = [];
  const fgL = [];
  const ovL = [];
  segs.forEach(sg => {
    addStyledSeg(sg, cc, { lyrRoute, rOpt: {}, on: true, hi: true, past: false, cls: 'drw-h', casL, fgL, ovL });
  });
  DRAW(casL, fgL, anim, ovL);

  // Budapest base marker (non-interactive in end-leg view)
  const hh = 32;
  const mBase = L.marker(lastBase.ll, {
    icon: L.divIcon({
      className: '',
      html: `<div class="bm on" style="width:${hh}px;height:${hh}px;--cc:var(--c-${cc});cursor:default">${D.B.length}</div>`,
      iconSize: [hh, hh],
      iconAnchor: [hh / 2, hh / 2]
    }),
    zIndexOffset: 2000,
    interactive: false
  }).addTo(lyrBases);
  mBase.bindTooltip(String(lastBase.n).split(' · ')[0], {
    permanent: true,
    direction: 'left',
    offset: [-hh / 2 - BASE_GAP_X, 0],
    className: 'lb lbase on'
  });
  S.BT.push({ m: mBase, d: 'left', w: hh, hh });

  // Airport BUD destination marker
  const budIdx = D.IDX['Аэропорт Будапешт (BUD)'];
  const budLl = budIdx ? [budIdx.s[1], budIdx.s[2]] : D.AIR_OUT;
  const mAir = L.marker(budLl, {
    icon: L.divIcon({
      className: '',
      html: `<div class="sm" style="--cc:var(--c-${cc})">${svgI('pln', '')}</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14]
    }),
    zIndexOffset: 600
  }).addTo(lyrSights);
  mAir.bindTooltip('Аэропорт BUD', {
    permanent: true,
    direction: 'right',
    offset: [12, 0],
    className: 'lb ls'
  });
  if (budIdx) {
    mAir.on('click', e => {
      L.DomEvent.stop(e);
      showPop(budIdx.bi, budIdx.si);
    });
  }

  (D.XFER[dk] || []).forEach(x => {
    const xcc = x.cc || cc;
    const m = L.marker(x.ll, {
      icon: L.divIcon({
        className: '',
        html: `<div class="xf" style="--cc:var(--c-${xcc})"></div>`,
        iconSize: [16, 16],
        iconAnchor: [8, 8]
      }),
      zIndexOffset: 2200
    }).addTo(lyrSights);
    m.on('click', e => {
      L.DomEvent.stop(e);
      showPop({ xf: 1, n: 'Пересадка · ' + x.n, ll: x.ll, d: dk, dr: x.d, ds: x.ds, u: x.u, cc: xcc });
    });
  });

  (D.LEGL[dk] || []).forEach(l => {
    const lcc = l.cc || cc;
    const isTrn = !!(l.trn || l.ico === 'trn' || l.ico === 'bus' || l.ico === 'metro');
    L.tooltip({
      permanent: true,
      direction: 'center',
      className: 'lb lleg' + (isTrn ? ' trn' : '') + (l.sh ? ' sh' : ''),
      interactive: false
    })
      .setLatLng(l.ll)
      .setContent(`<span class="mpill" style="--cc:var(--c-${lcc})">${svgI(l.ico || (l.trn ? 'trn' : 'car'), '')}${l.t}</span>`)
      .addTo(lyrSights);
  });

  renderViewpoints();
  retrimRoutes(true);
  if (!anim || RM()) schedDeclutter(0);
  const lls = [...segs.flatMap(sg => sg.p || []), lastBase.ll, budLl];
  fly(L.latLngBounds(lls), 13, anim);
}

// Single-day map renderer
export function renderDay(anim = true) {
  const { lyrRoute, lyrSights, lyrBases, rdStatic } = S;
  const dayKey = S.DAY;
  const dp = D.DAYPLAN[dayKey];
  if (!dp) return;
  const baseCc = ctB(dp.b);

  lyrRoute.clearLayers();
  lyrSights.clearLayers();
  lyrBases.clearLayers();
  S.BT = [];
  S.TRIMS = [];
  _lastTrimZoom = null;

  if (isSingleBase()) hideBgRoutes(S.map);
  else showBgRoutes(S.map);

  const st = stopsOf(dayKey);
  const r = D.DAYR[dayKey];
  const segs = daySegs(r);
  const pts = dayPts(r);
  const dayWalks = D.WALK.filter(w => w.d === dayKey);
  const dayLifts = D.LIFT.filter(l => l.d === dayKey);
  const dayXfers = D.XFER[dayKey] || [];
  const liftStops = new Set(dayLifts.map(l => l.s));
  const pureWalk = dp.walk === 1;

  // Merge duplicate station/transport hub .dn stops within <= 60 m into their clickable .xf Hub marker
  const hubByXf = new Map();
  const suppressedStops = new Set();
  st.forEach(s => {
    if (s.base != null) return;
    const ic = (s.s && s.s[3]) || '';
    if (!HUB_ICONS.has(ic)) return;
    let bestXi = -1;
    let bestD = XFER_HUB_KM;
    dayXfers.forEach((x, xi) => {
      if (hubByXf.has(xi) || !x || !x.ll) return;
      const d = hv(s.ll, x.ll);
      if (d <= bestD) {
        bestD = d;
        bestXi = xi;
      }
    });
    if (bestXi >= 0) {
      hubByXf.set(bestXi, s);
      suppressedStops.add(s.n);
    }
  });

  if (pureWalk && !dayWalks.length && !dayLifts.length && !isSingleBase()) {
    L.polyline(
      st.map(s => s.ll),
      {
        renderer: rdStatic,
        color: CC(baseCc),
        opacity: 0.5,
        weight: 2,
        dashArray: '2 6',
        lineCap: 'round',
        interactive: false
      }
    ).addTo(lyrRoute);
  }

  if (segs.length) {
    const casL = [];
    const fgL = [];
    const ovL = [];
    const useCanvas = !!(rdStatic && (segs.length > 3 || !anim || RM()));
    const rOpt = useCanvas ? { renderer: rdStatic } : {};
    const cls = useCanvas ? '' : 'drw-h';
    segs.forEach(sg => {
      addStyledSeg(sg, baseCc, { lyrRoute, rOpt, on: true, hi: true, past: false, cls, casL, fgL, ovL });
    });
    if (useCanvas) {
      fgL.forEach(l => l.bringToFront());
      ovL.forEach(l => l.bringToFront());
      DRAW([], [], false);
    } else {
      DRAW(casL, fgL, anim, ovL);
    }
  }

  const routedPts = [...pts, ...dayWalks.flatMap(w => w.c), ...dayLifts.flatMap(l => l.c)];
  if (!isSingleBase() && routedPts.length) {
    st.forEach(s => {
      if (s.base != null || s.walk || D.PARK[s.n] || liftStops.has(s.n) || suppressedStops.has(s.n)) return;
      let bd = 1e9;
      let bp = null;
      for (const p of routedPts) {
        const d = hv(p, s.ll);
        if (d < bd) {
          bd = d;
          bp = p;
        }
      }
      if (bd > 0.25 && bp) {
        L.polyline([bp, s.ll], {
          renderer: rdStatic,
          color: CC(ctOfPlace(s.n, baseCc)),
          opacity: 0.5,
          weight: 3,
          dashArray: '2 7',
          lineCap: 'round',
          interactive: false
        }).addTo(lyrRoute);
      }
    });
  }

  let n = 0;
  const seen = new Set();
  st.forEach(s => {
    if (s.base != null) {
      if (seen.has(s.base)) return;
      seen.add(s.base);
      const lab = isSingleBase() ? svgI('bed', '') : String(s.base + 1);
      const hh = 28;
      const w = hh;
      const m = L.marker(s.ll, {
        icon: L.divIcon({
          className: '',
          html: `<div class="bm on" style="width:${w}px;height:${hh}px;--cc:var(--c-${ctB(s.base)});cursor:default">${lab}</div>`,
          iconSize: [w, hh],
          iconAnchor: [w / 2, hh / 2]
        }),
        zIndexOffset: 2000,
        interactive: false
      }).addTo(lyrBases);
      m.bindTooltip(s.n, {
        permanent: true,
        direction: 'right',
        offset: [w / 2 + BASE_GAP_X, 0],
        className: 'lb lbase on'
      });
      S.BT.push({ m, d: 'right', w, hh });
      return;
    }
    if (suppressedStops.has(s.n)) return;
    n++;
    const cc = ctOfPlace(s.n, baseCc);
    const ic = s.s[3] || 'pin';
    const m = L.marker(s.ll, {
      icon: L.divIcon({
        className: '',
        html: `<div class="dn" data-i="${s.bi}_${s.si}" style="--cc:var(--c-${cc})">${svgI(ic, 'dnh')}${svgI(ic, 'dni')}</div>`,
        iconSize: [16, 16],
        iconAnchor: [8, 8]
      }),
      zIndexOffset: 1000 - n
    }).addTo(lyrSights);
    m.bindTooltip(nm(s.n), { permanent: true, direction: 'right', offset: [10, 0], className: 'lb ls' });
    m.on('click', e => {
      L.DomEvent.stop(e);
      showPop(s.bi, s.si);
    });
  });

  const pkPts = [];
  dayWalks.forEach(w => {
    const cc = w.cc || baseCc;
    const col = CC(cc);
    const isXfer = w.kind === 'xfer';
    const pCas = L.polyline(w.c, {
      renderer: rdStatic,
      color: CAS(),
      weight: isXfer ? 6.5 : 6,
      opacity: isXfer ? 0.9 : 0.72,
      interactive: false,
      lineJoin: 'round',
      lineCap: 'round'
    }).addTo(lyrRoute);
    const pFg = L.polyline(w.c, {
      renderer: rdStatic,
      color: col,
      weight: isXfer ? 3 : 3.2,
      dashArray: isXfer ? '3 6' : '0.5 7',
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false
    }).addTo(lyrRoute);
    if (isXfer && w.c.length >= 2) {
      const tsXf = w.ts || dayXfers.some(x => x.ll && hv(w.c[0], x.ll) <= XFER_HUB_KM);
      const teXf = w.te || dayXfers.some(x => x.ll && hv(w.c[w.c.length - 1], x.ll) <= XFER_HUB_KM);
      if (tsXf || teXf) {
        S.TRIMS.push({ raw: w.c, pls: [pCas, pFg], ts: tsXf ? 10 : 0, te: teXf ? 10 : 0 });
      }
    }
    if (w.p && !pkPts.some(p => hv(p, w.p) < PARK_DEDUP_KM)) {
      pkPts.push(w.p);
      const m = L.marker(w.p, {
        icon: L.divIcon({
          className: '',
          html: `<div class="pk" style="--cc:var(--c-${cc})">${svgI('pkg', 'dnh')}${svgI('pkg', 'dni')}</div>`,
          iconSize: [16, 16],
          iconAnchor: [8, 8]
        }),
        zIndexOffset: 900
      }).addTo(lyrSights);
      m.on('click', e => {
        L.DomEvent.stop(e);
        showPop({
          pk: 1,
          n: w.pn ? w.pn.split(' · ')[0] : 'Парковка',
          ll: w.p,
          d: w.d,
          dr: w.pn,
          ic: 'pkg',
          s: w.a,
          u: w.pu,
          q: w.pq,
          p: w.pp,
          paid: w.paid,
          note: w.pnote,
          cc,
          ds: `Оставляем машину здесь. Дальше пешком по пунктиру: ${w.t} с возвратом к машине.`
        });
      });
    }
    if (w.m && w.t) {
      L.tooltip({
        permanent: true,
        direction: 'center',
        className: isXfer ? 'lb lxfer' : 'lb lwk' + (pureWalk ? ' always' : ''),
        interactive: false
      })
        .setLatLng(w.m)
        .setContent(
          `<span class="mpill wk${isXfer ? ' xfer' : ''}" style="--cc:var(--c-${cc})">${svgI('wlk', '')}${w.t}</span>`
        )
        .addTo(lyrSights);
    }
  });

  dayLifts.forEach(lf => {
    const cc = lf.cc || baseCc;
    const kind = lf.kind || 'lift';
    const isBoat = kind === 'boat';
    const isSnow = kind === 'snow';
    const col = isBoat ? BOAT_COL() : CC(cc);
    const dotCss = isBoat ? col : `var(--c-${cc})`;
    const lt = liftLabel(lf);

    const pls = [];
    const pCas = L.polyline(lf.c, {
      renderer: rdStatic,
      color: CAS(),
      weight: 6.5,
      opacity: isBoat ? 0.88 : 0.84,
      interactive: false,
      lineCap: 'round',
      lineJoin: 'round'
    }).addTo(lyrRoute);
    pls.push(pCas);

    if (isBoat) {
      const pBoat = L.polyline(lf.c, {
        renderer: rdStatic,
        color: col,
        weight: 3.2,
        opacity: 0.95,
        dashArray: '6 5 2 5',
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false
      }).addTo(lyrRoute);
      pls.push(pBoat);
    } else if (isSnow) {
      const pSnow = L.polyline(lf.c, {
        renderer: rdStatic,
        color: col,
        weight: 3.4,
        opacity: 0.95,
        dashArray: '8 6',
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false
      }).addTo(lyrRoute);
      pls.push(pSnow);
    } else {
      const pCab = L.polyline(lf.c, {
        renderer: rdStatic,
        color: col,
        weight: 2.2,
        opacity: 0.95,
        interactive: false,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(lyrRoute);
      const pDot = L.polyline(lf.c, {
        renderer: rdStatic,
        color: col,
        weight: 5.4,
        opacity: 0.95,
        dashArray: '0.1 14',
        lineCap: 'round',
        interactive: false
      }).addTo(lyrRoute);
      pls.push(pCab, pDot);
    }

    if (lf.ts || lf.te) {
      S.TRIMS.push({ raw: lf.c, pls, ts: lf.ts ? 10 : 0, te: lf.te ? 10 : 0 });
    }
    if (!lf.ts) {
      L.marker(lf.c[0], {
        icon: L.divIcon({
          className: '',
          html: `<div class="st-dot" style="--cc:${dotCss}"></div>`,
          iconSize: [8, 8],
          iconAnchor: [4, 4]
        }),
        zIndexOffset: 1500,
        interactive: false
      }).addTo(lyrSights);
    }
    if (!lf.te && lf.c.length >= 2) {
      L.marker(lf.c[lf.c.length - 1], {
        icon: L.divIcon({
          className: '',
          html: `<div class="st-dot" style="--cc:${dotCss}"></div>`,
          iconSize: [8, 8],
          iconAnchor: [4, 4]
        }),
        zIndexOffset: 1500,
        interactive: false
      }).addTo(lyrSights);
    }
    if (Array.isArray(lf.mids)) {
      lf.mids.forEach(mid => {
        const mll = Array.isArray(mid) ? [mid[0], mid[1]] : mid && mid.ll;
        const mName = Array.isArray(mid) ? mid[2] || '' : (mid && mid.n) || '';
        if (!mll) return;
        const mm = L.marker(mll, {
          icon: L.divIcon({
            className: '',
            html: `<div class="mid-dot" style="--cc:${dotCss}" title="${esc(mName)}"></div>`,
            iconSize: [6, 6],
            iconAnchor: [3, 3]
          }),
          zIndexOffset: 1400
        }).addTo(lyrSights);
        if (mName) {
          mm.bindTooltip(mName, { permanent: true, direction: 'right', offset: [7, 0], className: 'lb ls mid-lb' });
          mm.on('click', e => {
            L.DomEvent.stop(e);
            showPop({
              mid: 1,
              ic: isBoat ? 'boat' : 'cbl',
              n: mName,
              ll: mll,
              d: dayKey,
              dr: isBoat ? `Промежуточный причал · ${lf.n}` : `Промежуточная станция · ${lf.n}`,
              ds: isBoat
                ? `Промежуточная остановка парома ${lf.n} — сходить не требуется.`
                : `Сквозная гондола ${lf.n} — выход из кабины не требуется.`,
              cc
            });
          });
        }
      });
    }
    if (lf.p && !pkPts.some(p => hv(p, lf.p) < PARK_DEDUP_KM)) {
      pkPts.push(lf.p);
      const m = L.marker(lf.p, {
        icon: L.divIcon({
          className: '',
          html: `<div class="pk" style="--cc:var(--c-${cc})">${svgI('pkg', 'dnh')}${svgI('pkg', 'dni')}</div>`,
          iconSize: [16, 16],
          iconAnchor: [8, 8]
        }),
        zIndexOffset: 900
      }).addTo(lyrSights);
      m.on('click', e => {
        L.DomEvent.stop(e);
        showPop({
          pk: 1,
          n: lf.pn || 'Парковка у канатки',
          ll: lf.p,
          d: lf.d,
          dr: lf.pn,
          ic: 'pkg',
          s: lf.s,
          u: lf.pu,
          q: lf.pq,
          p: lf.pp,
          paid: lf.paid,
          note: lf.pnote,
          cc,
          ds: lf.pds || `Оставляем машину у нижней станции. Дальше на канатке ${lf.n} (${lt} в одну сторону).`
        });
      });
    }
    const pillCls = 'mpill lf' + (isBoat ? ' lf-boat' : isSnow ? ' lf-snow' : '');
    const pillIco = lf.ico || (isBoat ? 'boat' : isSnow ? 'snow' : 'cbl');
    L.tooltip({
      permanent: true,
      direction: 'center',
      className: 'lb llift' + (lf.sh ? ' sh' : ''),
      interactive: false
    })
      .setLatLng(lf.m)
      .setContent(`<span class="${pillCls}" style="--cc:var(--c-${cc})">${svgI(pillIco, '')}${lt}</span>`)
      .addTo(lyrSights);
  });

  st.forEach(s => {
    if (s.base != null) return;
    const pk = D.PARK[s.n];
    if (!pk || pkPts.some(p => hv(p, pk) < PARK_DEDUP_KM)) return;
    pkPts.push(pk);
    const cc = ctOfPlace(s.n, baseCc);
    const nearNames = [
      ...new Set(
        st
          .filter(x => x.base == null && D.PARK[x.n] && hv(D.PARK[x.n], pk) < PARK_DEDUP_KM)
          .map(x => nm(x.n))
      )
    ];
    const info = D.PARK_INFO[s.n] || '';
    const parts = info.split(' · ');
    const title = parts[0] || 'Парковка · ' + nm(s.n);
    const sub = parts.slice(1).join(' · ') || nearNames.join(', ');
    const ds = info ? `${info}. Для: ${nearNames.join(', ')}.` : `Парковка для: ${nearNames.join(', ')}.`;
    const m = L.marker(pk, {
      icon: L.divIcon({
        className: '',
        html: `<div class="pk" style="--cc:var(--c-${cc})">${svgI('pkg', 'dnh')}${svgI('pkg', 'dni')}</div>`,
        iconSize: [16, 16],
        iconAnchor: [8, 8]
      }),
      zIndexOffset: 900
    }).addTo(lyrSights);
    m.on('click', e => {
      L.DomEvent.stop(e);
      showPop({
        pk: 1,
        n: title,
        ll: pk,
        d: dayKey,
        dr: sub,
        ic: 'pkg',
        s: s.n,
        near: nearNames.join(', '),
        cc,
        ds
      });
    });
  });

  // Transfer rings with zIndexOffset 2200 (above .bm 2000 & .dn 1000), never hidden by .sh
  dayXfers.forEach((x, xi) => {
    const cc = x.cc || baseCc;
    const hub = hubByXf.get(xi) || null;
    const diAttr = hub ? ` data-i="${hub.bi}_${hub.si}"` : '';
    const m = L.marker(x.ll, {
      icon: L.divIcon({
        className: '',
        html: `<div class="xf"${diAttr} style="--cc:var(--c-${cc})"></div>`,
        iconSize: [16, 16],
        iconAnchor: [8, 8]
      }),
      zIndexOffset: 2200
    }).addTo(lyrSights);
    if (hub) {
      m.bindTooltip(nm(hub.n), { permanent: true, direction: 'right', offset: [11, 0], className: 'lb ls' });
    }
    m.on('click', e => {
      L.DomEvent.stop(e);
      showPop({
        xf: 1,
        n: 'Пересадка · ' + x.n,
        ll: x.ll,
        d: dayKey,
        dr: x.d,
        ds: x.ds,
        u: x.u,
        hub,
        cc
      });
    });
  });

  (D.LEGL[dayKey] || []).forEach(l => {
    const cc = l.cc || baseCc;
    const isTrn = !!(l.trn || l.ico === 'trn' || l.ico === 'bus' || l.ico === 'metro');
    L.tooltip({
      permanent: true,
      direction: 'center',
      className: 'lb lleg' + (isTrn ? ' trn' : '') + (l.sh ? ' sh' : ''),
      interactive: false
    })
      .setLatLng(l.ll)
      .setContent(
        `<span class="mpill" style="--cc:var(--c-${cc})">${svgI(l.ico || (l.trn ? 'trn' : 'car'), '')}${l.t}</span>`
      )
      .addTo(lyrSights);
  });

  renderViewpoints();
  retrimRoutes(true);
  if (!anim || RM()) schedDeclutter(0);
}

// Popover rendering & GPU translate3d positioning (zero per-frame layout reflows)
function clearMobilePopInline(pop) {
  if (pop.style.left) pop.style.left = '';
  if (pop.style.right) pop.style.right = '';
  if (pop.style.top) pop.style.top = '';
  if (pop.style.bottom) pop.style.bottom = '';
  if (pop.style.width) pop.style.width = '';
}

function setDesktopPopPos(pop, x, y) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  if (rx === _lastPopX && ry === _lastPopY) return;
  _lastPopX = rx;
  _lastPopY = ry;
  pop.style.transform = `translate3d(${rx}px, ${ry}px, 0)`;
}

function applyMobilePopPosition(pop) {
  const cards = $('#cards');
  const W = innerWidth;
  const H = innerHeight;
  const c = (cards && (cards.querySelector('.card2.cur') || cards.children[0])) || null;
  const r = c && c.getBoundingClientRect();
  const cw = r ? r.width : W - 40;
  const gap = r ? Math.max(8, H - r.bottom) : 12;
  pop.style.transform = '';
  _lastPopX = null;
  _lastPopY = null;
  pop.style.left = pop.style.right = (W - cw) / 2 + 'px';
  pop.style.top = 'auto';
  pop.style.width = 'auto';
  pop.style.bottom = (r ? H - r.top + gap : S.cardsH + 8) + 'px';
  const pr = pop.getBoundingClientRect();
  _popW = pr.width;
  _popH = pr.height;
  return pr;
}

export function refreshPopMetrics() {
  const pop = $('#pop');
  if (!pop || !S.map) return;
  _mcRect = S.map.getContainer().getBoundingClientRect();
  if (!pop.classList.contains('on')) return;
  if (WIDE()) {
    clearMobilePopInline(pop);
    _popW = pop.offsetWidth;
    _popH = pop.offsetHeight;
    _lastPopX = null;
    _lastPopY = null;
  } else {
    applyMobilePopPosition(pop);
  }
}

export function placePop() {
  const pop = $('#pop');
  if (!S.POPLL || !pop || !pop.classList.contains('on') || !S.map) return;
  if (!WIDE()) return;
  if (pop.style.left || pop.style.top || pop.style.right || pop.style.bottom || pop.style.width) {
    clearMobilePopInline(pop);
    _popW = pop.offsetWidth;
    _popH = pop.offsetHeight;
    _lastPopX = null;
    _lastPopY = null;
  }
  if (!_mcRect) _mcRect = S.map.getContainer().getBoundingClientRect();
  if (!_popW || !_popH) {
    _popW = pop.offsetWidth;
    _popH = pop.offsetHeight;
  }
  const pt = S.map.latLngToContainerPoint(S.POPLL);
  const x = Math.min(innerWidth - _popW - 10, Math.max(S.SW + 20, _mcRect.left + pt.x - _popW / 2));
  const y = Math.min(innerHeight - _popH - 10, Math.max(S.topH + 10, _mcRect.top + pt.y + 24));
  setDesktopPopPos(pop, x, y);
}

export function schedPlacePop() {
  if (_placePopRaf || _popZoomAnim || !WIDE() || !S.POPLL) return;
  _placePopRaf = requestAnimationFrame(() => {
    _placePopRaf = 0;
    if (!_popZoomAnim) placePop();
  });
}

export async function showPop(bi, si) {
  const seq = ++_popSeq;
  const tripSeq = getTripSeq();
  const savedPrev = _pendingPrev;
  _pendingPrev = null;
  const ob = typeof bi === 'object' && bi !== null;
  if (!D.placesExtraLoaded && (!ob || bi.pk || bi.hub)) {
    try {
      await ensurePlacesExtra(S.TRIP);
    } catch (e) {}
    if (seq !== _popSeq || tripSeq !== getTripSeq()) return;
  }
  if (!ob && (!D.B[bi] || !D.B[bi].all[si])) return;

  const pop = $('#pop');
  const map = S.map;
  if (!pop || !map) return;

  // Capture open state BEFORE modifying classList so S.PREV is never overwritten when switching A -> B
  const wasOpen = pop.classList.contains('on');
  if (!wasOpen) {
    S.PREV = savedPrev || { c: map.getCenter(), z: map.getZoom() };
  }

  selDn(ob ? (bi.hub ? `${bi.hub.bi}_${bi.hub.si}` : null) : `${bi}_${si}`);
  delete pop.dataset.vp;

  let ll;
  let title;
  const dayFallbackCc = S.DAY && D.DAYPLAN[S.DAY] ? ctB(D.DAYPLAN[S.DAY].b) : (S.TRIP && S.TRIP.cc) || 'fr';

  if (ob) {
    ll = bi.vp ? bi.v.ll : bi.ll;
    title = bi.vp ? bi.v.n : bi.n;
    const cc = bi.cc || (bi.vp && bi.v.cc) || (bi.s && ctOfPlace(bi.s, dayFallbackCc)) || dayFallbackCc;
    pop.dataset.ctry = cc;

    if (bi.vp) {
      const v = bi.v;
      const dk = bi.d || '';
      pop.dataset.vp = '1';
      selVp(v.id);
      const tB =
        v.t === 'quick'
          ? '<span class="vp-b vp-q">По пути · 5–15 мин</span>'
          : '<span class="vp-b vp-o">Дольше / в запас</span>';
      const dayB = dk ? `<span class="vp-b vp-d">${escH(dk)}</span>` : '';
      const tktHtml = v.tkt ? renderTicketObj(v.tkt, 'cam') : '';
      const pkObj = vpParkObj(v);
      const pkHtml = pkObj ? renderParkBox(v.pk, pkObj) : '';
      const pkBtn =
        v.pku || v.pk
          ? `<a class="btn btn-secondary" href="${escAttr(vpParkUrl(v))}" target="_blank" rel="noopener">${svgI('car')}К парковке</a>`
          : '';
      const vHost = v.site ? siteHost(v.site) : '';
      const vSiteLbl = v.sitel || 'Официальный сайт';
      const siteBtn = v.site
        ? `<a class="btn btn-secondary" href="${escAttr(v.site)}" target="_blank" rel="noopener" title="${escAttr(vSiteLbl)}${vHost ? ' · ' + escAttr(vHost) : ''}">${svgI('web')}Сайт</a>`
        : '';
      pop.innerHTML = `<div class="pic">${svgI('cam', '')}</div><div class="pop-main"><h3>${escH(v.n)}</h3><div class="vp-badges">${tB}${dayB}</div>${v.det ? `<p class="pop-meta"><span class="drv">${escH(v.det)}</span></p>` : ''}${tktHtml}${pkHtml}${v.cam ? `<p class="pop-desc">${escH(v.cam)}</p>` : ''}${v.win ? `<p class="pop-tip"><b>Свет и зима:</b> ${escH(v.win)}</p>` : ''}<div class="hl"><a class="btn btn-secondary" href="${escAttr(vpMapUrl(v))}" target="_blank" rel="noopener">${svgI('pin')}Google Maps</a>${pkBtn}${siteBtn}</div></div><button class="x" aria-label="Закрыть">${svgI('x', '')}</button>`;
    } else if (bi.xf) {
      let hubBody = '';
      let extraBtns = '';
      let hasHubDesc = false;
      let xMap = bi.u || gSearchU(String(bi.n || '').replace(/^Пересадка\s*·\s*/, ''));
      if (bi.hub && bi.hub.s) {
        const hs = bi.hub.s;
        const hName = hs[0];
        const pk = D.PARK[hName];
        const pki = getParkData(hName, pk);
        const hd = D.DESC[hName];
        const pr = D.PRICE[hName];
        const site = (D.SITE && D.SITE[hName]) || (D.MENU && D.MENU[hName]) || '';
        const siteMeta = (D.SITE_LABEL && D.SITE_LABEL[hName]) || 'Официальный сайт';
        hubBody += renderTicket(hName, pr, !!(pk || pki), hs[3]);
        hubBody += renderParkBox(pk, pki);
        if (hd && hd[1]) {
          hubBody += `<p class="pop-desc">${hd[1]}</p>`;
          hasHubDesc = true;
        }
        if (hd && hd[2]) {
          const tipLbl =
            hs[3] === 'fod' || hs[3] === 'cof' || hs[3] === 'mnt' || hs[3] === 'trn' || hs[3] === 'car' || hs[3] === 'pln'
              ? 'Важно:'
              : 'Интересно:';
          hubBody += `<p class="pop-tip"><b>${tipLbl}</b> ${hd[2]}</p>`;
        }
        xMap = gm(hs) || xMap;
        const host = site ? siteHost(site) : '';
        if (site) {
          extraBtns += `<a class="btn btn-secondary" href="${escAttr(site)}" target="_blank" rel="noopener" title="${escAttr(siteMeta)}${host ? ' · ' + escAttr(host) : ''}">${svgI('web')}Сайт</a>`;
        }
      }
      pop.innerHTML = `<div class="pic">${svgI('xf', '')}</div><div class="pop-main"><h3>${escH(bi.n)}</h3><p class="pop-meta"><b>${escH(bi.d)}</b> · <span class="drv">${escH(bi.dr)}</span></p>${!hasHubDesc && bi.ds ? `<p class="pop-desc">${escH(bi.ds)}</p>` : ''}${hubBody}<div class="hl"><a class="btn btn-secondary" href="${escAttr(xMap)}" target="_blank" rel="noopener">${svgI('pin')}Google Maps</a>${extraBtns}</div></div><button class="x" aria-label="Закрыть">${svgI('x', '')}</button>`;
    } else if (bi.mid) {
      const mMap = gSearchU(bi.n);
      pop.innerHTML = `<div class="pic">${svgI(bi.ic || 'cbl', '')}</div><div class="pop-main"><h3>${escH(bi.n)}</h3><p class="pop-meta"><b>${escH(bi.d)}</b> · <span class="drv">${escH(bi.dr)}</span></p><p class="pop-desc">${escH(bi.ds)}</p><div class="hl"><a class="btn btn-secondary" href="${escAttr(mMap)}" target="_blank" rel="noopener">${svgI('pin')}На карте</a></div></div><button class="x" aria-label="Закрыть">${svgI('x', '')}</button>`;
    } else {
      const pki = getParkData(bi.s, ll);
      const pkData =
        bi.p != null || bi.paid != null
          ? {
              n: (pki && pki.n) || bi.dr || bi.n,
              p: bi.p,
              paid: bi.paid,
              note: bi.note || (pki && pki.note),
              u: bi.u || (pki && pki.u),
              q: bi.q || (pki && pki.q)
            }
          : pki;
      const pkTitle = (pkData && pkData.n) || bi.n || 'Парковка';
      title = pkTitle;
      const pkQ = (pkData && pkData.q) || bi.q || pkTitle;
      const pkUrl = bi.u || (pkData && pkData.u) || gSearchU(pkQ);
      const gNav = gDirU(pkQ);
      const subMeta =
        bi.dr && bi.dr !== pkTitle && !pkTitle.includes(bi.dr)
          ? bi.dr
          : bi.s
            ? nm(bi.s)
            : 'Парковка';
      const pkBox =
        pkData && (pkData.p || pkData.paid != null || pkData.note)
          ? renderParkBox(ll, pkData, 'Тариф парковки')
          : '';
      const rawDesc = bi.near && pkBox ? `Парковка для: ${bi.near}.` : bi.ds || '';
      const noteLow = ((pkData && pkData.note) || '').toLowerCase();
      const descDup =
        pkBox &&
        !bi.near &&
        rawDesc &&
        (noteLow.includes(rawDesc.toLowerCase()) ||
          (rawDesc.toLowerCase().includes(pkTitle.toLowerCase()) && (!noteLow || rawDesc.toLowerCase().includes(noteLow))));
      const descTxt = descDup ? '' : rawDesc;
      pop.innerHTML = `<div class="pic">${svgI('pkg', '')}</div><div class="pop-main"><h3>${escH(pkTitle)}</h3><p class="pop-meta"><b>${escH(bi.d)}</b> · <span class="drv">${escH(subMeta)}</span></p>${pkBox}${descTxt ? `<p class="pop-desc">${escH(descTxt)}</p>` : ''}<div class="hl"><a class="btn btn-secondary" href="${escAttr(gNav)}" target="_blank" rel="noopener">${svgI('car')}Навигатор</a><a class="btn btn-secondary" href="${escAttr(pkUrl)}" target="_blank" rel="noopener">${svgI('pin')}На карте</a></div></div><button class="x" aria-label="Закрыть">${svgI('x', '')}</button>`;
    }
  } else {
    const b = D.B[bi];
    const s = b.all[si];
    const en = si < b.en.length;
    ll = [s[1], s[2]];
    title = nm(s[0]);
    pop.dataset.ctry = ctP(s, bi);
    const pk = D.PARK[s[0]];
    const pki = getParkData(s[0], pk);
    const isFood = s[3] === 'fod' || s[3] === 'cof';
    const siteAudit = D.SITE && D.SITE[s[0]];
    const siteMenu = D.MENU && D.MENU[s[0]];
    const site = siteAudit || siteMenu || '';
    const siteMeta = (D.SITE_LABEL && D.SITE_LABEL[s[0]]) || 'Официальный сайт';
    const siteLbl = isFood || (!siteAudit && siteMenu) ? 'Сайт / меню' : 'Сайт';
    const d = D.DESC[s[0]];
    const pr = D.PRICE[s[0]];
    let body = '';
    body += renderTicket(s[0], pr, !!(pk || pki), s[3]);
    body += renderParkBox(pk, pki);
    if (d) {
      if (d[1]) body += `<p class="pop-desc">${d[1]}</p>`;
      const tipLbl =
        isFood || s[3] === 'mnt' || s[3] === 'trn' || s[3] === 'car' || s[3] === 'pln'
          ? 'Важно:'
          : 'Интересно:';
      if (d[2]) body += `<p class="pop-tip"><b>${tipLbl}</b> ${d[2]}</p>`;
    }
    const pkHref =
      (pki && pki.u) ||
      (pki && pki.q
        ? gSearchU(pki.q)
        : pki && pki.n
          ? gSearchU(pki.n)
          : pk
            ? gSearchU('Parking ' + s[0])
            : '');
    const navBtn = pkHref
      ? `<a class="btn btn-secondary" href="${escAttr(pkHref)}" target="_blank" rel="noopener">${svgI('car')}К парковке</a>`
      : '';
    const host = site ? siteHost(site) : '';
    const siteBtn = site
      ? `<a class="btn btn-secondary" href="${escAttr(site)}" target="_blank" rel="noopener" title="${escAttr(siteMeta)}${host ? ' · ' + escAttr(host) : ''}" aria-label="${escAttr(siteMeta)}${host ? ' ' + escAttr(host) : ''}">${svgI('web')}${siteLbl}</a>`
      : '';
    pop.innerHTML = `<div class="pic">${svgI(s[3], '')}</div><div class="pop-main"><h3>${escH(title)}</h3><p class="pop-meta"><b>${escH(s[4])}</b> · <span class="drv">${escH(s[5])}</span></p>${body}<p class="pop-base">${en ? 'по дороге в' : 'база'}: ${escH(b.n)}</p><div class="hl"><a class="btn btn-secondary" href="${escAttr(gm(s))}" target="_blank" rel="noopener">${svgI('pin')}Google Maps</a>${navBtn}${siteBtn}</div></div><button class="x" aria-label="Закрыть">${svgI('x', '')}</button>`;
  }

  if (S.SELT) map.removeLayer(S.SELT);
  S.SELT = L.tooltip({
    permanent: true,
    direction: 'right',
    offset: [16, 0],
    className: 'lb ls sel'
  })
    .setLatLng(ll)
    .setContent(title)
    .addTo(map);

  S.POPLL = ll;
  if (!wasOpen) pop.classList.add('on');
  const closeBtn = pop.querySelector('.x');
  if (closeBtn) closeBtn.onclick = closePop;

  const W = innerWidth;
  const H = innerHeight;
  let cx;
  let cy;
  if (!_mcRect) _mcRect = map.getContainer().getBoundingClientRect();

  if (WIDE()) {
    clearMobilePopInline(pop);
    _popW = pop.offsetWidth;
    _popH = pop.offsetHeight;
    const l = S.SW + 20;
    cx = (l + W) / 2;
    cy = Math.max(S.topH + 40, (S.topH + H) / 2 - (_popH + 26) / 2);
    const tx = Math.min(W - _popW - 10, Math.max(S.SW + 20, cx - _popW / 2));
    const ty = Math.min(H - _popH - 10, Math.max(S.topH + 10, cy + 24));
    _lastPopX = null;
    _lastPopY = null;
    setDesktopPopPos(pop, tx, ty);
  } else {
    const pr = applyMobilePopPosition(pop);
    cx = W / 2;
    cy = (S.topH + pr.top) / 2;
  }

  const z = Math.max(map.getZoom(), 14);
  const p = map.project(S.POPLL, z).subtract([cx - _mcRect.left - _mcRect.width / 2, cy - _mcRect.top - _mcRect.height / 2]);
  stopMapAnim(map);
  if (RM()) {
    _popZoomAnim = false;
    map.setView(map.unproject(p, z), z, { animate: false });
    if (WIDE()) placePop();
    schedDeclutter(0);
  } else {
    _popZoomAnim = true;
    map.setView(map.unproject(p, z), z, { animate: true, duration: ANIM_DUR });
  }
}

export function hidePop() {
  ++_popSeq;
  if (!_suppressFlyForPop) {
    ++_dotClickSeq;
    _pendingPrev = null;
  }
  _popZoomAnim = false;
  if (_placePopRaf) {
    cancelAnimationFrame(_placePopRaf);
    _placePopRaf = 0;
  }
  const pop = $('#pop');
  selDn(null);
  if (pop) {
    delete pop.dataset.vp;
    pop.classList.remove('on');
    pop.style.transform = '';
    clearMobilePopInline(pop);
  }
  S.POPLL = null;
  S.PREV = null;
  _popW = 0;
  _popH = 0;
  _lastPopX = null;
  _lastPopY = null;
  if (S.SELT && S.map) {
    S.map.removeLayer(S.SELT);
    S.SELT = null;
    if (!_suppressFlyForPop) schedDeclutter(0);
  }
}

export function closePop() {
  const pv = S.PREV;
  hidePop();
  if (pv && S.map) {
    stopMapAnim(S.map);
    if (RM()) S.map.setView(pv.c, pv.z, { animate: false });
    else S.map.setView(pv.c, pv.z, { animate: true, duration: ANIM_DUR });
  }
}
