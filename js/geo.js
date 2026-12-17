// Eurotour · Geometry, Polyline5 decoding, distance, solar sunset & proportional transfer trimming

const _polyCache = new Map();

export function decodePoly5(str) {
  if (!str || typeof str !== 'string') return [];
  const cached = _polyCache.get(str);
  if (cached) return cached;
  const pts = [];
  let idx = 0;
  let lat = 0;
  let lng = 0;
  const len = str.length;
  while (idx < len) {
    let b;
    let shift = 0;
    let res = 0;
    do {
      b = str.charCodeAt(idx++) - 63;
      res |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && idx < len);
    lat += (res & 1) ? ~(res >> 1) : (res >> 1);
    if (idx >= len) break;

    shift = 0;
    res = 0;
    do {
      b = str.charCodeAt(idx++) - 63;
      res |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && idx < len);
    lng += (res & 1) ? ~(res >> 1) : (res >> 1);

    pts.push([lat / 1e5, lng / 1e5]);
  }
  _polyCache.set(str, pts);
  return pts;
}

export function hv(a, b) {
  const t = Math.PI / 180;
  const x =
    Math.sin((b[0] - a[0]) * t / 2) ** 2 +
    Math.cos(a[0] * t) * Math.cos(b[0] * t) * Math.sin((b[1] - a[1]) * t / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(x)));
}

const _DAYS_BEFORE_MON = [0, 0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];

export function sunset(k, ll, tzOffset = 1) {
  const [dd, mm] = k.split('.').map(Number);
  const n = (_DAYS_BEFORE_MON[mm] || 0) + dd;
  const Bb = 2 * Math.PI * (n - 81) / 364;
  const eot = 9.87 * Math.sin(2 * Bb) - 7.53 * Math.cos(Bb) - 1.5 * Math.sin(Bb);
  const de = 23.44 * Math.sin(2 * Math.PI * (n - 81) / 365) * Math.PI / 180;
  const f = ll[0] * Math.PI / 180;
  const H =
    Math.acos(
      (Math.sin(-0.833 * Math.PI / 180) - Math.sin(f) * Math.sin(de)) /
        (Math.cos(f) * Math.cos(de))
    ) * 180 / Math.PI;
  const off = Number.isFinite(tzOffset) ? tzOffset : 1;
  const m = Math.round(720 - 4 * ll[1] - eot + 4 * H + off * 60);
  return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0');
}

export function rtSegs(rt) {
  if (!rt) return [];
  if (Array.isArray(rt)) return rt.length ? [{ p: rt }] : [];
  return rt.s || [];
}

export function rtPts(rt) {
  return rtSegs(rt).flatMap(sg => sg.p || []);
}

export function daySegs(r) {
  if (!r) return [];
  if (r.s) return r.s;
  return r.c && r.c.length ? [{ p: r.c }] : [];
}

export function dayPts(r) {
  return daySegs(r).flatMap(sg => sg.p || []);
}

export function segCountrySlices(sg, fallbackCc = 'fr') {
  const pts = sg && sg.p;
  if (!pts || !pts.length) return [];
  const cs = sg.cs;
  if (Array.isArray(cs) && cs.length) {
    const out = cs
      .map(([c, a, b]) => {
        const a0 = Math.max(0, a);
        const b0 = Math.min(pts.length - 1, b);
        return { c: c || fallbackCc, a: a0, b: b0, p: pts.slice(a0, b0 + 1) };
      })
      .filter(s => s.p.length >= 2);
    if (out.length) return out;
  }
  return [{ c: fallbackCc, a: 0, b: pts.length - 1, p: pts }];
}

// Proportional endpoint trim down to tot >= 12 px so short lifts and rail hops
// preserve visible transfer gaps even on compact mobile zooms.
export function trimEnds(map, raw, z, ts, te) {
  const n = raw ? raw.length : 0;
  if (n < 2 || (!ts && !te)) return { i0: 0, p0: raw[0], i1: n - 1, p1: raw[n - 1] };
  const cum = new Array(n);
  let prev = map.project(raw[0], z);
  cum[0] = 0;
  for (let i = 1; i < n; i++) {
    const pt = map.project(raw[i], z);
    cum[i] = cum[i - 1] + Math.hypot(pt.x - prev.x, pt.y - prev.y);
    prev = pt;
  }
  const tot = cum[n - 1];
  if (tot < 12) return { i0: 0, p0: raw[0], i1: n - 1, p1: raw[n - 1] };

  const tsEff = ts ? Math.min(ts, tot * 0.28) : 0;
  const teEff = te ? Math.min(te, tot * 0.28) : 0;

  let i0 = 0;
  let p0 = raw[0];
  let i1 = n - 1;
  let p1 = raw[n - 1];

  if (tsEff > 0) {
    for (let i = 0; i < n - 1; i++) {
      if (cum[i + 1] >= tsEff) {
        const s = cum[i + 1] - cum[i];
        const f = s > 1e-6 ? (tsEff - cum[i]) / s : 0;
        i0 = i;
        p0 = [
          raw[i][0] + f * (raw[i + 1][0] - raw[i][0]),
          raw[i][1] + f * (raw[i + 1][1] - raw[i][1])
        ];
        break;
      }
    }
  }

  if (teEff > 0) {
    const target = tot - teEff;
    for (let i = n - 1; i > 0; i--) {
      if (cum[i - 1] <= target) {
        const s = cum[i] - cum[i - 1];
        const f = s > 1e-6 ? (cum[i] - target) / s : 0;
        i1 = i;
        p1 = [
          raw[i][0] + f * (raw[i - 1][0] - raw[i][0]),
          raw[i][1] + f * (raw[i - 1][1] - raw[i][1])
        ];
        break;
      }
    }
  }

  return { i0, p0, i1, p1 };
}

export function sliceTrim(raw, a, b, tr) {
  if (tr.i1 <= tr.i0 || b <= tr.i0 || a >= tr.i1) return [];
  const lo = Math.max(a, tr.i0);
  const hi = Math.min(b, tr.i1);
  const out = [a <= tr.i0 ? tr.p0 : raw[a]];
  for (let k = lo + 1; k < hi; k++) out.push(raw[k]);
  out.push(b >= tr.i1 ? tr.p1 : raw[b]);
  return out.length >= 2 ? out : [];
}
