#!/usr/bin/env python3
"""Reproducible data extraction, geometry repair, and Polyline5 build script for Eurotour.

Reads the baseline monolith directly from `git show d9b98b1:index.html` (and denser OSM walk
geometries from `git show 749e727:index.html`), applies all audited transport & geometry
fixes, precomputes country codes/splits/gradients (eliminating runtime CTRY/pip()), encodes
all route/walk/lift polylines with deduplicated Google Polyline5, and emits the 6 runtime
JSON files under `data/`.

Zero third-party dependencies (Python 3.10+ stdlib only).
"""

from __future__ import annotations

import copy
import json
import math
import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = REPO_ROOT / "data"
BASELINE_REV = "d9b98b1"
DENSE_WALK_REV = "749e727"
VALID_CC = {"fr", "de", "ch", "li", "at", "it", "hu"}
EUROPE_BBOX = (41.0, 52.0, -2.0, 24.0)  # min_lat, max_lat, min_lng, max_lng


def git_show_index(rev: str) -> str:
    """Read index.html at a specific git revision without touching the working tree."""
    out = subprocess.check_output(
        ["git", "-C", str(REPO_ROOT), "show", f"{rev}:index.html"]
    )
    return out.decode("utf-8")


def extract_js_var(html: str, name: str):
    """Extract a JSON-literal JS variable defined via `const NAME=` or `window.NAME=`."""
    pat = re.compile(
        rf"(?:^const\s+{re.escape(name)}\s*=|window\.{re.escape(name)}\s*=)",
        re.MULTILINE,
    )
    m = pat.search(html)
    if not m:
        raise ValueError(f"Could not find JS variable {name!r}")
    obj, _ = json.JSONDecoder().raw_decode(html, m.end())
    return obj


def hv(a: list[float], b: list[float]) -> float:
    """Haversine distance in kilometers between two [lat, lng] points."""
    r = 6371.0
    dlat = math.radians(b[0] - a[0])
    dlng = math.radians(b[1] - a[1])
    x = (
        math.sin(dlat / 2.0) ** 2
        + math.cos(math.radians(a[0]))
        * math.cos(math.radians(b[0]))
        * math.sin(dlng / 2.0) ** 2
    )
    return 2.0 * r * math.asin(min(1.0, math.sqrt(x)))


def _round_half_away(val: float) -> int:
    return int(math.floor(val + 0.5)) if val >= 0 else int(math.ceil(val - 0.5))


def encode_poly5(pts: list[list[float]]) -> str:
    """Encode [[lat, lng], ...] into a Google Encoded Polyline (precision 1e5)."""
    out: list[str] = []
    prev_lat = 0
    prev_lng = 0
    for lat, lng in pts:
        ilat = _round_half_away(lat * 1e5)
        ilng = _round_half_away(lng * 1e5)
        for delta in (ilat - prev_lat, ilng - prev_lng):
            sv = ~(delta << 1) if delta < 0 else (delta << 1)
            while sv >= 0x20:
                out.append(chr((0x20 | (sv & 0x1F)) + 63))
                sv >>= 5
            out.append(chr(sv + 63))
        prev_lat = ilat
        prev_lng = ilng
    return "".join(out)


def decode_poly5(encoded: str) -> list[list[float]]:
    """Decode a Google Encoded Polyline (precision 1e5) into [[lat, lng], ...]."""
    pts: list[list[float]] = []
    idx = 0
    n = len(encoded)
    lat = 0
    lng = 0
    while idx < n:
        for is_lng in (False, True):
            shift = 0
            result = 0
            while True:
                b = ord(encoded[idx]) - 63
                idx += 1
                result |= (b & 0x1F) << shift
                shift += 5
                if b < 0x20:
                    break
            delta = ~(result >> 1) if (result & 1) else (result >> 1)
            if is_lng:
                lng += delta
            else:
                lat += delta
        pts.append([lat / 1e5, lng / 1e5])
    return pts


def max_poly5_error_m(pts: list[list[float]], encoded: str) -> float:
    """Compute maximum point-wise Haversine round-trip error (in meters)."""
    dec = decode_poly5(encoded)
    if len(dec) != len(pts):
        raise ValueError(f"Polyline5 length mismatch: {len(dec)} != {len(pts)}")
    return max((hv(a, b) * 1000.0 for a, b in zip(pts, dec)), default=0.0)


class CountryIndex:
    """Exact Python port of the CTRY point-in-polygon + segC country splitter."""

    def __init__(self, ctry_raw: dict[str, list[list[list[float]]]]):
        self.ct: list[tuple[str, list[tuple[list[list[float]], tuple[float, float, float, float]]]]] = []
        for cc, rings in ctry_raw.items():
            indexed = []
            for r in rings:
                lats = [p[0] for p in r]
                lngs = [p[1] for p in r]
                indexed.append((r, (min(lats), max(lats), min(lngs), max(lngs))))
            self.ct.append((cc, indexed))

    @staticmethod
    def _pip(p: list[float], r: list[list[float]]) -> bool:
        y, x = p[0], p[1]
        ins = False
        n = len(r)
        j = n - 1
        for i in range(n):
            yi, xi = r[i][0], r[i][1]
            yj, xj = r[j][0], r[j][1]
            if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
                ins = not ins
            j = i
        return ins

    def ct_of(self, p: list[float]) -> str | None:
        lat, lng = p[0], p[1]
        for cc, rings in self.ct:
            for r, (min_lat, max_lat, min_lng, max_lng) in rings:
                if min_lat <= lat <= max_lat and min_lng <= lng <= max_lng and self._pip(p, r):
                    return cc
        return None

    def seg_c(self, pts: list[list[float]]) -> list[list]:
        """Return [[cc, a, b], ...] with inclusive indices a..b (pts[a:b+1])."""
        n = len(pts)
        if n == 0:
            return []
        cs = [self.ct_of(p) for p in pts]
        last = next((c for c in cs if c), "fr")
        for i in range(n):
            if cs[i]:
                last = cs[i]
            else:
                cs[i] = last

        runs: list[dict] = []
        s = 0
        for i in range(1, n + 1):
            if i == n or cs[i] != cs[s]:
                runs.append({"c": cs[s], "a": s, "b": i})
                s = i

        def run_km(r: dict) -> float:
            d = 0.0
            for i in range(r["a"] + 1, r["b"]):
                d += hv(pts[i - 1], pts[i])
            if r["b"] < n:
                d += hv(pts[r["b"] - 1], pts[r["b"]])
            return d

        changed = True
        while changed and len(runs) > 1:
            changed = False
            mi = -1
            mk = 2.5
            for i, r in enumerate(runs):
                if r["c"] == "li":
                    continue
                k = run_km(r)
                if k < mk:
                    mk = k
                    mi = i
            if mi >= 0:
                t = mi - 1 if mi > 0 else 1
                runs[t]["a"] = min(runs[t]["a"], runs[mi]["a"])
                runs[t]["b"] = max(runs[t]["b"], runs[mi]["b"])
                runs.pop(mi)
                changed = True
            i = 1
            while i < len(runs):
                if runs[i]["c"] == runs[i - 1]["c"]:
                    runs[i - 1]["b"] = runs[i]["b"]
                    runs.pop(i)
                else:
                    i += 1

        out: list[list] = []
        for r in runs:
            a = r["a"]
            b = min(n - 1, r["b"])
            out.append([r["c"], a, b])
        return out


def hausdorff_m(c1: list[list[float]], c2: list[list[float]]) -> float:
    d1 = max(min(hv(p, q) for q in c2) for p in c1)
    d2 = max(min(hv(p, q) for q in c1) for p in c2)
    return max(d1, d2) * 1000.0


def snap_closed_walk_to_parking(pts: list[list[float]], p: list[float]) -> list[list[float]]:
    """Prepend/append verified parking coordinate p onto a walk loop without long jumps."""
    p5 = [round(p[0], 5), round(p[1], 5)]
    dist_km = hv(p5, pts[0])
    if dist_km <= 0.05:
        return pts
    is_closed = hv(pts[0], pts[-1]) < 0.02
    prefix = [p5]
    if dist_km > 0.20:
        mid = [round((p5[0] + pts[0][0]) / 2.0, 5), round((p5[1] + pts[0][1]) / 2.0, 5)]
        prefix.append(mid)
    out = prefix + pts
    if is_closed:
        out = out + list(reversed(prefix))
    return out


def compute_strip_grad(
    dayr_norm: dict,
    dayplan: dict,
    bases: list[dict],
    polylines_dec: dict[str, list[list[float]]],
) -> dict[str, list[list]]:
    """Precompute [[cc, ratio], ...] strip color proportions for every day."""
    grad: dict[str, list[list]] = {}
    for d, dp in dayplan.items():
        r = dayr_norm.get(d, {})
        segs = r.get("s", [])
        parts: list[list] = []
        if segs and dp.get("walk") != 1:
            tot = 0.0
            raw_parts: list[tuple[str, float]] = []
            for sg in segs:
                pts = polylines_dec[sg["ref"]]
                for cc, a, b in sg["cs"]:
                    sub = pts[a : b + 1]
                    dist = sum(hv(sub[i - 1], sub[i]) for i in range(1, len(sub)))
                    tot += dist
                    raw_parts.append((cc, dist))
            if tot > 0:
                merged: list[list] = []
                for cc, dist in raw_parts:
                    if dist <= 0:
                        continue
                    if merged and merged[-1][0] == cc:
                        merged[-1][1] += dist
                    else:
                        merged.append([cc, dist])
                ratios = [round(dist / tot, 4) for _, dist in merged]
                # Ensure exact sum 1.0 on largest segment
                diff = round(1.0 - sum(ratios), 4)
                if ratios and diff != 0:
                    max_idx = max(range(len(ratios)), key=lambda i: ratios[i])
                    ratios[max_idx] = round(ratios[max_idx] + diff, 4)
                parts = [[merged[i][0], ratios[i]] for i in range(len(merged))]
        if not parts:
            parts = [[bases[dp["b"]]["cc"], 1.0]]
        grad[d] = parts
    return grad


def apply_fixes(
    *,
    B: list[dict],
    DAYPLAN: dict,
    ROUTES: list,
    DAYR: dict,
    WALK: list[dict],
    WALK_749: list[dict],
    LIFT: list[dict],
    XFER: dict,
    ELEV: dict,
    L_END: dict,
    MAPS_URL: dict,
    MVD: list[str],
) -> dict[str, list[str]]:
    """Apply all audited transport & geometry repairs deterministically."""
    log: dict[str, list[str]] = {
        "23.01": [],
        "endpoints": [],
        "walks_restored": [],
        "elev": [],
        "other": [],
    }

    # --- 1. 8.02 L_END bus mode ---
    L_END["leg"]["trn"] = 0
    L_END["leg"]["bus"] = 1
    log["other"].append("L_END: set trn=0, bus=1 for 8.02 Budapest airport bus")

    # --- 2. 23.01 cable cars, Bort, transfers, and Lauterbrunnen spur ---
    # 2a. Prefix '~' on Лаутербруннен и Штауббах in DAYPLAN['23.01'].s
    dp23 = DAYPLAN["23.01"]["s"]
    for idx, stop in enumerate(dp23):
        if stop == "Лаутербруннен и Штауббах":
            dp23[idx] = "~Лаутербруннен и Штауббах"
            log["23.01"].append("DAYPLAN['23.01']: prefixed '~' to Лаутербруннен и Штауббах")
            break

    # 2b. Reconcile Berggasthaus Bort (1570 м) with LIFT[0] Bort vertex [46.6388, 8.0498]
    bort_vertex = LIFT[0]["c"][1]  # [46.6388, 8.0498]
    for s in B[1]["pl"]:
        if s[0] == "Berggasthaus Bort (1570 м)":
            old_ll = [s[1], s[2]]
            s[1], s[2] = bort_vertex[0], bort_vertex[1]
            log["23.01"].append(
                f"Berggasthaus Bort aligned {old_ll} -> {bort_vertex} (on LIFT[0] Bort vertex)"
            )
            break

    # 2c. LIFT[1] (Männlichenbahn): snap c[0] to Grindelwald Terminal XFER & set ts=1
    gt_ll = XFER["23.01"][0]["ll"]  # [46.6255, 8.0171]
    old_gt = LIFT[1]["c"][0]
    LIFT[1]["c"][0] = [gt_ll[0], gt_ll[1]]
    LIFT[1]["ts"] = 1
    LIFT[1]["te"] = 1
    log["23.01"].append(f"LIFT[1] Männlichenbahn: snapped c[0] {old_gt} -> {gt_ll}, set ts=1, te=1")

    # 2d. LIFT[2] (Канатка Männlichen – Венген): structured dn=950, clean t="5 мин", ts=1, te=1
    LIFT[2]["t"] = "5 мин"
    LIFT[2].pop("up", None)
    LIFT[2]["dn"] = 950
    LIFT[2]["ts"] = 1
    LIFT[2]["te"] = 1
    log["23.01"].append("LIFT[2] Männlichen–Венген: t='5 мин', dn=950 (no up), ts=1, te=1")

    # 2e. DAYR['23.01'].s[0] (WAB train): set ts=1
    DAYR["23.01"]["s"][0]["ts"] = 1
    log["23.01"].append("DAYR['23.01'].s[0] (WAB): set ts=1")

    # 2f. XFER['23.01']: add Männlichen & Wengen; align Lauterbrunnen & Zweilütschinen to DAYR splits
    xf_gt = XFER["23.01"][0]
    xf_lb = XFER["23.01"][1]
    xf_zl = XFER["23.01"][2]

    lb_split = DAYR["23.01"]["s"][0]["p"][-1]  # [46.59656, 7.90838]
    zl_split = DAYR["23.01"]["s"][1]["p"][-1]  # [46.63353, 7.90065]
    xf_lb["ll"] = [lb_split[0], lb_split[1]]
    xf_zl["ll"] = [zl_split[0], zl_split[1]]

    xf_mannlichen = {
        "ll": [46.6131, 7.9409],
        "n": "Männlichen (2225 м)",
        "d": "Гондола Männlichenbahn → Канатка Männlichen–Венген",
        "ds": (
            "Пересадка на гребне Männlichen (2225 м) с гондолы из Гриндельвальда "
            "на канатную дорогу спуска в Венген (5 мин · ↓950 м, по пассу CHF 61)."
        ),
        "u": MAPS_URL.get(
            "Männlichen (2225 м)",
            "https://www.google.com/maps/search/?api=1&query=M%C3%A4nnlichen%2C+3818+Grindelwald%2C+Switzerland",
        ),
    }
    xf_wengen = {
        "ll": [46.6056, 7.9224],
        "n": "Венген (вокзал / канатка)",
        "d": "Канатка Männlichen–Венген → поезд WAB",
        "ds": (
            "Спуск на канатке в бесшумный Венген; короткий переход до вокзала "
            "Wengernalpbahn и поезд WAB вниз в Лаутербруннен (11 мин, по пассу CHF 61)."
        ),
        "u": "https://www.google.com/maps/search/?api=1&query=Wengen+Railway+Station%2C+3823+Wengen%2C+Switzerland",
    }
    XFER["23.01"] = [xf_gt, xf_mannlichen, xf_wengen, xf_lb, xf_zl]
    log["23.01"].append(
        "XFER['23.01']: added Männlichen [46.6131,7.9409] & Венген [46.6056,7.9224]; "
        f"aligned Вокзал Лаутербруннен -> {lb_split}, Zweilütschinen -> {zl_split}"
    )

    # --- 3. 22.01 Lörrach, 3.02 Freilassing/Salzburg Hbf, 5.02 Wien Hbf/Kelenföld ---
    # 3a. 22.01 Lörrach
    XFER["22.01"][1]["d"] = XFER["22.01"][1]["d"].replace("175 км", "174 км")
    lorrach_split = [47.6055, 7.6605]  # Matches DAYR.s[1][-1] (3.2m) & DAYR.s[2][0] (3.9m)
    XFER["22.01"][1]["ll"] = list(lorrach_split)
    ROUTES[1]["xf"][1] = list(lorrach_split)
    for s in B[1]["en"]:
        if s[0] == "Лёррах (старт авто 12 сут.)":
            s[1], s[2] = lorrach_split[0], lorrach_split[1]
            break
    log["endpoints"].append(
        "22.01 Lörrach: fixed 175->174 км; aligned XFER, ROUTES[1].xf[1], and stop to [47.6055, 7.6605]"
    )

    # 3b. 3.02 Freilassing & Salzburg Hbf
    ROUTES[7]["xf"][0] = list(XFER["3.02"][0]["ll"])  # [47.83689, 12.97672]
    sbg_split = list(DAYR["3.02"]["s"][1]["p"][-1])  # [47.81309, 13.04577]
    XFER["3.02"][1]["ll"] = list(sbg_split)
    ROUTES[7]["xf"][1] = list(sbg_split)
    log["endpoints"].append(
        f"3.02: aligned ROUTES[7].xf[0] to Freilassing Bhf & Salzburg Hbf XFER/xf to {sbg_split}"
    )

    # 3c. 5.02 Wien Hbf (ts=1) & Budapest-Kelenföld
    DAYR["5.02"]["s"][0]["ts"] = 1
    ROUTES[8]["s"][0]["ts"] = 1
    kel_split = list(DAYR["5.02"]["s"][1]["p"][0])  # [47.4643, 19.0206]
    XFER["5.02"][1]["ll"] = list(kel_split)
    ROUTES[8]["xf"][1] = list(kel_split)
    log["endpoints"].append(
        f"5.02: set ts=1 on Wien Hbf s[0]; aligned Budapest-Kelenföld XFER/xf to {kel_split}"
    )

    # --- 4. Re-snap drifted LIFT.c[0] to verified LIFT.p ---
    # 4a. 30.01 LIFT[13] Kronplatz 2000 (Riscone) — 1.58 km fix without dogleg
    lf13 = LIFT[13]
    p13 = [round(lf13["p"][0], 5), round(lf13["p"][1], 5)]
    top13 = lf13["c"][-1]
    mid13 = [round((p13[0] + top13[0]) / 2.0, 5), round((p13[1] + top13[1]) / 2.0, 5)]
    lf13["c"] = [p13, mid13, top13]
    lf13["m"] = list(mid13)
    log["endpoints"].append(f"30.01 LIFT[13] Kronplatz: snapped c[0] to {p13}, straightened mid {mid13}")

    # 4b. 30.01 LIFT[12] Тре Чиме snowmobile — trim outdated southern points before Lago d'Antorno
    lf12 = LIFT[12]
    p12 = [round(lf12["p"][0], 5), round(lf12["p"][1], 5)]
    nearest_i = min(range(len(lf12["c"])), key=lambda i: hv(p12, lf12["c"][i]))
    lf12["c"] = [p12] + lf12["c"][nearest_i:]
    log["endpoints"].append(
        f"30.01 LIFT[12] Тре Чиме: trimmed c[:{nearest_i}] and started at Lago d'Antorno {p12}"
    )

    # 4c. Remaining lifts with p > 50m from c[0]
    for idx, lf in enumerate(LIFT):
        if idx in (12, 13) or not lf.get("p"):
            continue
        p5 = [round(lf["p"][0], 5), round(lf["p"][1], 5)]
        d_m = hv(p5, lf["c"][0]) * 1000.0
        if d_m > 50.0:
            old_c0 = lf["c"][0]
            lf["c"][0] = p5
            log["endpoints"].append(
                f"{lf['d']} LIFT[{idx}] {lf['n']}: snapped c[0] {old_c0} -> {p5} (was {d_m:.1f} m)"
            )

    # --- 5. Restore strictly denser OSM WALK geometry from 749e727 for identical corridors ---
    for wi, w in enumerate(WALK):
        best_old = None
        for ow in WALK_749:
            if ow["d"] != w["d"] or len(ow["c"]) <= len(w["c"]):
                continue
            # Require identical start & end AND same corridor (Hausdorff < 180 m, km within 10%)
            if (
                hv(w["c"][0], ow["c"][0]) * 1000.0 < 15.0
                and hv(w["c"][-1], ow["c"][-1]) * 1000.0 < 15.0
                and abs(w["km"] - ow["km"]) / max(w["km"], 0.1) <= 0.10
                and hausdorff_m(w["c"], ow["c"]) < 180.0
            ):
                if best_old is None or len(ow["c"]) > len(best_old["c"]):
                    best_old = ow
        if best_old is not None:
            old_n = len(w["c"])
            w["c"] = copy.deepcopy(best_old["c"])
            log["walks_restored"].append(
                f"{w['d']} WALK[{wi}] ({w.get('a') or w['t']}): restored denser 749e727 OSM geometry {old_n} -> {len(w['c'])} pts"
            )

    # --- 6. Re-snap drifted WALK.c[0] to verified WALK.p ---
    for wi, w in enumerate(WALK):
        if not w.get("p"):
            continue
        d_m = hv(w["p"], w["c"][0]) * 1000.0
        if d_m > 50.0:
            w["c"] = snap_closed_walk_to_parking(w["c"], w["p"])
            log["endpoints"].append(
                f"{w['d']} WALK[{wi}] ({w.get('a') or w['t']}): snapped loop start/end to p (was {d_m:.1f} m)"
            )

    # --- 7. Sync ELEV[d].km and ELEV[L1..L8].km with DAYR[d].km ---
    for k, ev in ELEV.items():
        if k in DAYR:
            old_km = ev.get("km")
            new_km = DAYR[k]["km"]
            if old_km != new_km:
                ev["km"] = new_km
                log["elev"].append(f"ELEV[{k}].km: {old_km} -> {new_km}")
        elif k.startswith("L") and k[1:].isdigit():
            li = int(k[1:])
            if 1 <= li <= len(MVD):
                d0 = MVD[li - 1]
                old_km = ev.get("km")
                new_km = DAYR[d0]["km"]
                if old_km != new_km:
                    ev["km"] = new_km
                    log["elev"].append(f"ELEV[{k}].km ({d0}): {old_km} -> {new_km}")

    return log


def normalize_segments(obj) -> list[dict]:
    """Normalize either a raw [[lat,lng],...] array, {c:[...]}, or {s:[...]} into [{p,ts,te}]."""
    if isinstance(obj, list):
        return [{"p": obj, "ts": 0, "te": 0}] if obj else []
    if isinstance(obj, dict):
        if "s" in obj:
            return [
                {"p": sg["p"], "ts": 1 if sg.get("ts") else 0, "te": 1 if sg.get("te") else 0}
                for sg in obj["s"]
                if sg.get("p")
            ]
        if obj.get("c"):
            return [{"p": obj["c"], "ts": 0, "te": 0}]
    return []


def verify_outputs(
    itinerary: dict,
    routes: dict,
    places_extra: dict,
    viewpoints: dict,
    guide: dict,
    basemap: dict,
    max_err_m: float,
) -> None:
    """Strict self-verification matching all contract & geometry invariants."""
    B = itinerary["B"]
    DAYPLAN = itinerary["DAYPLAN"]
    assert len(B) == 9, f"Expected 9 bases, got {len(B)}"
    assert len(DAYPLAN) == 20, f"Expected 20 days, got {len(DAYPLAN)}"

    places = {}
    for bi, b in enumerate(B):
        assert b["cc"] in VALID_CC, f"Invalid base cc: {b['cc']}"
        for grp in ("en", "pl"):
            for s in b[grp]:
                places[s[0]] = [s[1], s[2]]
    assert len(places) == 162, f"Expected 162 places, got {len(places)}"
    assert len(itinerary["PLACE_CC"]) == 162
    assert set(itinerary["PLACE_CC"].keys()) == set(places.keys())
    assert all(cc in VALID_CC for cc in itinerary["PLACE_CC"].values())

    # Orphan & completeness checks
    for tbl_name, tbl in (
        ("NAME", itinerary["NAME"]),
        ("PARK", itinerary["PARK"]),
        ("DESC", places_extra["DESC"]),
        ("PRICE", places_extra["PRICE"]),
        ("MAPS_URL", places_extra["MAPS_URL"]),
        ("SITE", places_extra["SITE"]),
        ("SITE_LABEL", places_extra["SITE_LABEL"]),
        ("TICKET", places_extra["TICKET"]),
        ("PARK_INFO", places_extra["PARK_INFO"]),
        ("PARK_DATA", places_extra["PARK_DATA"]),
        ("MENU", places_extra["MENU"]),
    ):
        orphans = set(tbl.keys()) - set(places.keys())
        assert not orphans, f"Orphan keys in {tbl_name}: {orphans}"
    for req in ("DESC", "PRICE", "MAPS_URL"):
        missing = set(places.keys()) - set(places_extra[req].keys())
        assert not missing, f"Missing places in {req}: {missing}"

    # DAYPLAN stop resolution
    for d, dp in DAYPLAN.items():
        for raw in dp["s"]:
            if raw.startswith("@"):
                bi = int(raw[1:])
                assert 0 <= bi < len(B)
            else:
                name = raw.lstrip("~")
                assert name in places, f"Unresolved DAYPLAN[{d}] stop: {name}"

    # L_END check
    assert itinerary["L_END"]["leg"]["trn"] == 0 and itinerary["L_END"]["leg"]["bus"] == 1

    # Viewpoints check
    vp_dict = viewpoints["VIEWPOINTS"]
    assert len(vp_dict) == 12
    vp_items = [v for items in vp_dict.values() for v in items]
    assert len(vp_items) == 52, f"Expected 52 viewpoints, got {len(vp_items)}"
    for v in vp_items:
        assert v["cc"] in VALID_CC
        assert "drn" in v and "drn_t" in v

    # Routes / Polylines checks
    assert routes["version"] == 1 and routes["encoding"] == "polyline5"
    assert len(routes["routes"]) == 9
    assert len(routes["dayr"]) == 20
    assert len(routes["stripGrad"]) == 20
    assert len(routes["walk"]) == 31
    assert len(routes["lift"]) == 17

    polys = routes["polylines"]
    assert len(polys) == len(set(polys.values())), "Duplicate polyline string detected in polylines!"
    assert max_err_m < 2.0, f"Polyline5 round-trip error {max_err_m:.3f} m >= 2 m"

    dec_cache = {ref: decode_poly5(pstr) for ref, pstr in polys.items()}
    min_lat, max_lat, min_lng, max_lng = EUROPE_BBOX

    def check_pts(pts, label):
        assert len(pts) >= 2, f"{label}: fewer than 2 points"
        for lat, lng in pts:
            assert min_lat <= lat <= max_lat and min_lng <= lng <= max_lng, (
                f"{label}: point {[lat, lng]} outside Europe bbox"
            )

    for ref, pts in dec_cache.items():
        check_pts(pts, f"polylines[{ref}]")

    def check_segs(segs, label):
        for si, sg in enumerate(segs):
            assert sg["ref"] in dec_cache, f"{label}.s[{si}]: missing ref {sg['ref']}"
            assert sg["ts"] in (0, 1) and sg["te"] in (0, 1)
            pts = dec_cache[sg["ref"]]
            cs = sg["cs"]
            assert cs, f"{label}.s[{si}]: empty cs"
            assert cs[0][1] == 0 and cs[-1][2] == len(pts) - 1, f"{label}.s[{si}]: cs bounds {cs} vs len {len(pts)}"
            for k, (cc, a, b) in enumerate(cs):
                assert cc in VALID_CC
                assert 0 <= a < b <= len(pts) - 1, f"{label}.s[{si}]: invalid cs[{k}]={[cc,a,b]}"
                if k > 0:
                    assert cs[k - 1][2] == a, f"{label}.s[{si}]: cs discontinuity {cs[k-1]} -> {cs[k]}"

    for i, rt in enumerate(routes["routes"]):
        check_segs(rt["s"], f"routes[{i}]")
    for d, dr in routes["dayr"].items():
        check_segs(dr["s"], f"dayr[{d}]")

    # ROUTES <-> DAYR sync for MVD + 20.01
    day_for_route = ["20.01"] + itinerary["MVD"]
    for i, d in enumerate(day_for_route):
        rs = routes["routes"][i]["s"]
        ds = routes["dayr"][d]["s"]
        assert len(rs) == len(ds), f"routes[{i}] vs dayr[{d}] segment count mismatch"
        for j in range(len(rs)):
            assert rs[j]["ref"] == ds[j]["ref"]
            assert rs[j]["ts"] == ds[j]["ts"] and rs[j]["te"] == ds[j]["te"]

    # Lifts invariants
    for i, lf in enumerate(routes["lift"]):
        pts = decode_poly5(lf["poly"])
        check_pts(pts, f"lift[{i}]")
        assert lf["cc"] in VALID_CC
        assert lf["s"] in places
        assert lf["t"] and "↑" not in lf["t"] and "↓" not in lf["t"], f"lift[{i}] baked arrow in t: {lf['t']}"
        assert (lf.get("up", 0) > 0) or (lf.get("dn", 0) > 0), f"lift[{i}] missing up/dn"
        if lf.get("p"):
            d_m = hv(lf["p"], pts[0]) * 1000.0
            assert d_m <= 50.0, f"lift[{i}] p <-> c[0] drift {d_m:.1f} m > 50 m"

    # Walks invariants
    for i, w in enumerate(routes["walk"]):
        pts = decode_poly5(w["poly"])
        check_pts(pts, f"walk[{i}]")
        assert w["cc"] in VALID_CC
        if w.get("p"):
            d_m = hv(w["p"], pts[0]) * 1000.0
            assert d_m <= 50.0, f"walk[{i}] p <-> c[0] drift {d_m:.1f} m > 50 m"

    # Explicit 23.01 regression checks
    xf23 = routes["xfer"]["23.01"]
    assert len(xf23) == 5, f"Expected 5 transfers on 23.01, got {len(xf23)}"
    assert routes["lift"][1]["ts"] == 1 and routes["lift"][1]["te"] == 1
    assert routes["lift"][2]["ts"] == 1 and routes["lift"][2]["te"] == 1
    assert routes["lift"][2]["dn"] == 950 and "up" not in routes["lift"][2]
    assert routes["dayr"]["23.01"]["s"][0]["ts"] == 1
    assert "~Лаутербруннен и Штауббах" in DAYPLAN["23.01"]["s"]

    # XFER snap checks (every XFER touching a segment endpoint/lift must be <= 50 m)
    for d, xlist in routes["xfer"].items():
        segs = routes["dayr"][d]["s"]
        lifts = [lf for lf in routes["lift"] if lf["d"] == d]
        endpoints = []
        for sg in segs:
            pts = dec_cache[sg["ref"]]
            endpoints.append((pts[0], sg["ts"]))
            endpoints.append((pts[-1], sg["te"]))
        for lf in lifts:
            pts = decode_poly5(lf["poly"])
            endpoints.append((pts[0], 1 if lf.get("ts") else 0))
            endpoints.append((pts[-1], 1 if lf.get("te") else 0))
        for xi, x in enumerate(xlist):
            assert x["cc"] in VALID_CC
            min_d = min(hv(x["ll"], ep) * 1000.0 for ep, _ in endpoints)
            assert min_d <= 50.0, f"xfer[{d}][{xi}] ({x['n']}) min dist to endpoint = {min_d:.1f} m > 50 m"
            for ep, flag in endpoints:
                if hv(x["ll"], ep) * 1000.0 <= 60.0:
                    assert flag == 1, f"xfer[{d}][{xi}] ({x['n']}) touches endpoint without ts/te=1!"

    # ELEV sync checks
    for k, ev in routes["elev"].items():
        assert "km" in ev, f"elev[{k}] missing km"
        if k in routes["dayr"]:
            assert ev["km"] == routes["dayr"][k]["km"]
        elif k.startswith("L"):
            d0 = itinerary["MVD"][int(k[1:]) - 1]
            assert ev["km"] == routes["dayr"][d0]["km"]
        assert 0 <= ev["mx"][0] < len(ev["h"]), f"elev[{k}] invalid mx index"

    # Guide & Basemap checks
    assert len(guide["BORDER"]) == 7
    assert len(guide["HNOTE"]) == 9
    assert len(guide["AM_MAP"]) == 20
    assert len(guide["TM_MAP"]) == 11
    assert len(guide["BK"]) == 31
    assert len(guide["CHECKLIST"]) == 18
    assert len(guide["GUIDE_SECS"]) == 3
    assert set(basemap.keys()) == {"land", "lakes", "rivers"}


def write_json(path: Path, obj) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    path.write_bytes(raw)
    return len(raw)


def main() -> int:
    rev = sys.argv[1] if len(sys.argv) > 1 else BASELINE_REV
    html = git_show_index(rev)
    html_749 = git_show_index(DENSE_WALK_REV)

    # Extract all baseline variables losslessly
    BASEMAP = extract_js_var(html, "BASEMAP")
    ROUTES = extract_js_var(html, "ROUTES")
    DAYR = extract_js_var(html, "DAYR")
    ELEV = extract_js_var(html, "ELEV")
    CTRY = extract_js_var(html, "CTRY")

    AIR_IN = extract_js_var(html, "AIR_IN")
    m_ao = re.search(r"AIR_OUT\s*=\s*(\[[^\]]+\])", html)
    if not m_ao:
        raise ValueError("AIR_OUT not found")
    AIR_OUT = json.loads(m_ao.group(1))
    m_mvd = re.search(r"const\s+MVD\s*=\s*new\s+Set\((\[[^\]]+\])\)", html)
    if not m_mvd:
        raise ValueError("MVD not found")
    MVD = json.loads(m_mvd.group(1))

    NAME = extract_js_var(html, "NAME")
    B = extract_js_var(html, "B")
    DAYPLAN = extract_js_var(html, "DAYPLAN")
    PARK = extract_js_var(html, "PARK")
    PARK_INFO = extract_js_var(html, "PARK_INFO")
    MENU = extract_js_var(html, "MENU")
    WALK = extract_js_var(html, "WALK")
    LIFT = extract_js_var(html, "LIFT")
    LEGL = extract_js_var(html, "LEGL")
    XFER = extract_js_var(html, "XFER")
    DESC = extract_js_var(html, "DESC")
    PRICE = extract_js_var(html, "PRICE")
    MAPS_URL = extract_js_var(html, "MAPS_URL")
    SITE = extract_js_var(html, "SITE")
    SITE_LABEL = extract_js_var(html, "SITE_LABEL")
    TICKET = extract_js_var(html, "TICKET")
    PARK_DATA = extract_js_var(html, "PARK_DATA")
    BORDER = extract_js_var(html, "BORDER")
    HNOTE = extract_js_var(html, "HNOTE")
    AM_MAP = extract_js_var(html, "AM_MAP")
    TM_MAP = extract_js_var(html, "TM_MAP")
    BK = extract_js_var(html, "BK")
    CHECKLIST = extract_js_var(html, "CHECKLIST")
    GUIDE_SECS = extract_js_var(html, "GUIDE_SECS")
    VIEWPOINTS = extract_js_var(html, "VIEWPOINTS")
    TRN_DAY = extract_js_var(html, "TRN_DAY")
    L_END = extract_js_var(html, "L_END")

    WALK_749 = extract_js_var(html_749, "WALK")

    # Apply all audited transport & geometry fixes before encoding
    fix_log = apply_fixes(
        B=B,
        DAYPLAN=DAYPLAN,
        ROUTES=ROUTES,
        DAYR=DAYR,
        WALK=WALK,
        WALK_749=WALK_749,
        LIFT=LIFT,
        XFER=XFER,
        ELEV=ELEV,
        L_END=L_END,
        MAPS_URL=MAPS_URL,
        MVD=MVD,
    )

    # Build CTRY point-in-polygon index
    cidx = CountryIndex(CTRY)

    # Precompute base cc and PLACE_CC
    for b in B:
        b["cc"] = cidx.ct_of(b["ll"]) or "fr"

    PLACE_CC: dict[str, str] = {}
    for bi, b in enumerate(B):
        for grp in ("en", "pl"):
            for s in b[grp]:
                PLACE_CC[s[0]] = cidx.ct_of([s[1], s[2]]) or b["cc"]

    # Deduplicated Polyline5 registry shared across dayr and routes
    polylines: dict[str, str] = {}
    poly_to_ref: dict[str, str] = {}
    polylines_dec: dict[str, list[list[float]]] = {}
    cs_cache: dict[str, list[list]] = {}
    max_err_m = 0.0
    total_raw_route_pts = 0
    dedup_hits = 0

    def register_poly(pts: list[list[float]], hint_id: str) -> str:
        nonlocal max_err_m, total_raw_route_pts, dedup_hits
        total_raw_route_pts += len(pts)
        enc = encode_poly5(pts)
        err = max_poly5_error_m(pts, enc)
        if err > max_err_m:
            max_err_m = err
        if enc in poly_to_ref:
            dedup_hits += 1
            return poly_to_ref[enc]
        ref = hint_id
        suffix = 1
        while ref in polylines:
            ref = f"{hint_id}_{suffix}"
            suffix += 1
        polylines[ref] = enc
        poly_to_ref[enc] = ref
        dec = decode_poly5(enc)
        polylines_dec[ref] = dec
        cs_cache[ref] = cidx.seg_c(dec)
        return ref

    # Encode DAYR first so segment IDs are cleanly keyed by day (e.g. "22.01_0")
    dayr_norm: dict[str, dict] = {}
    for d, dr in DAYR.items():
        segs_in = normalize_segments(dr)
        segs_out = []
        for si, sg in enumerate(segs_in):
            ref = register_poly(sg["p"], f"{d}_{si}")
            segs_out.append(
                {"ref": ref, "ts": sg["ts"], "te": sg["te"], "cs": cs_cache[ref]}
            )
        dayr_norm[d] = {"km": dr.get("km", 0), "min": dr.get("min", 0), "s": segs_out}

    # Encode ROUTES (reusing DAYR polyline refs automatically -> 0 duplicates!)
    routes_norm: list[dict] = []
    for ri, rt in enumerate(ROUTES):
        segs_in = normalize_segments(rt)
        segs_out = []
        for si, sg in enumerate(segs_in):
            ref = register_poly(sg["p"], f"R{ri}_{si}")
            segs_out.append(
                {"ref": ref, "ts": sg["ts"], "te": sg["te"], "cs": cs_cache[ref]}
            )
        xf = rt.get("xf", []) if isinstance(rt, dict) else []
        routes_norm.append({"s": segs_out, "xf": xf})

    strip_grad = compute_strip_grad(dayr_norm, DAYPLAN, B, polylines_dec)

    # Encode WALK with Polyline5 + precomputed cc
    walk_out: list[dict] = []
    for w in WALK:
        enc = encode_poly5(w["c"])
        max_err_m = max(max_err_m, max_poly5_error_m(w["c"], enc))
        item = {k: v for k, v in w.items() if k != "c"}
        item["cc"] = cidx.ct_of(w["m"]) or B[DAYPLAN[w["d"]]["b"]]["cc"]
        item["poly"] = enc
        walk_out.append(item)

    # Encode LIFT with Polyline5 + precomputed cc
    lift_out: list[dict] = []
    for lf in LIFT:
        enc = encode_poly5(lf["c"])
        max_err_m = max(max_err_m, max_poly5_error_m(lf["c"], enc))
        item = {k: v for k, v in lf.items() if k != "c"}
        item["cc"] = cidx.ct_of(lf["m"]) or B[DAYPLAN[lf["d"]]["b"]]["cc"]
        item["poly"] = enc
        lift_out.append(item)

    # Precompute cc for LEGL & XFER
    legl_out: dict[str, list[dict]] = {}
    for d, items in LEGL.items():
        base_cc = B[DAYPLAN[d]["b"]]["cc"]
        legl_out[d] = [{**it, "cc": cidx.ct_of(it["ll"]) or base_cc} for it in items]

    xfer_out: dict[str, list[dict]] = {}
    for d, items in XFER.items():
        base_cc = B[DAYPLAN[d]["b"]]["cc"]
        xfer_out[d] = [{**it, "cc": cidx.ct_of(it["ll"]) or base_cc} for it in items]

    # Precompute cc for VIEWPOINTS (100% lossless including drn/drn_t)
    vp_out: dict[str, list[dict]] = {}
    for d, items in VIEWPOINTS.items():
        base_cc = B[DAYPLAN[d]["b"]]["cc"]
        vp_out[d] = [{**it, "cc": cidx.ct_of(it["ll"]) or base_cc} for it in items]

    # Assemble the 6 JSON files strictly matching contract #11
    itinerary_json = {
        "B": B,
        "DAYPLAN": DAYPLAN,
        "NAME": NAME,
        "PARK": PARK,
        "PLACE_CC": PLACE_CC,
        "MVD": MVD,
        "TRN_DAY": TRN_DAY,
        "L_END": L_END,
        "AIR_IN": AIR_IN,
        "AIR_OUT": AIR_OUT,
    }
    routes_json = {
        "version": 1,
        "encoding": "polyline5",
        "polylines": polylines,
        "routes": routes_norm,
        "dayr": dayr_norm,
        "stripGrad": strip_grad,
        "walk": walk_out,
        "lift": lift_out,
        "legl": legl_out,
        "xfer": xfer_out,
        "elev": ELEV,
    }
    places_extra_json = {
        "DESC": DESC,
        "PRICE": PRICE,
        "MAPS_URL": MAPS_URL,
        "SITE": SITE,
        "SITE_LABEL": SITE_LABEL,
        "TICKET": TICKET,
        "PARK_INFO": PARK_INFO,
        "PARK_DATA": PARK_DATA,
        "MENU": MENU,
    }
    viewpoints_json = {"VIEWPOINTS": vp_out}
    guide_json = {
        "BORDER": BORDER,
        "HNOTE": HNOTE,
        "AM_MAP": AM_MAP,
        "TM_MAP": TM_MAP,
        "BK": BK,
        "CHECKLIST": CHECKLIST,
        "GUIDE_SECS": GUIDE_SECS,
    }
    basemap_json = BASEMAP

    # Verify all invariants before writing
    verify_outputs(
        itinerary_json,
        routes_json,
        places_extra_json,
        viewpoints_json,
        guide_json,
        basemap_json,
        max_err_m,
    )

    outputs = [
        ("itinerary.json", itinerary_json),
        ("routes.json", routes_json),
        ("places-extra.json", places_extra_json),
        ("viewpoints.json", viewpoints_json),
        ("guide.json", guide_json),
        ("basemap.json", basemap_json),
    ]

    total_bytes = 0
    print("=== Written data/*.json ===")
    for fname, obj in outputs:
        sz = write_json(DATA_DIR / fname, obj)
        total_bytes += sz
        print(f"  data/{fname:18s}: {sz:7,d} B ({sz/1024:6.1f} KB)")
    print(f"  TOTAL (6 files)        : {total_bytes:7,d} B ({total_bytes/1024:6.1f} KB)")

    # Polyline5 & deduplication stats
    raw_geo_bytes = sum(
        len(json.dumps(x, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
        for x in (ROUTES, DAYR, WALK, LIFT, LEGL, XFER, ELEV, CTRY)
    )
    routes_bytes = (DATA_DIR / "routes.json").stat().st_size
    unique_poly_pts = sum(len(v) for v in polylines_dec.values())
    print("\n=== Polyline5 & Deduplication Stats ===")
    print(f"  Unique polylines       : {len(polylines)} (dedup hits reused across routes/dayr: {dedup_hits})")
    print(f"  Unique route points    : {unique_poly_pts:,d} (vs {total_raw_route_pts:,d} total refs)")
    print(f"  Max Polyline5 error    : {max_err_m:.3f} m (< 2.0 m)")
    print(f"  Raw ROUTES+DAYR+WALK+LIFT+LEGL+XFER+ELEV+CTRY : {raw_geo_bytes:,d} B ({raw_geo_bytes/1024:.1f} KB)")
    print(f"  New data/routes.json (CTRY dropped)           : {routes_bytes:,d} B ({routes_bytes/1024:.1f} KB)")
    print(f"  Savings                                       : {raw_geo_bytes - routes_bytes:,d} B (-{(1 - routes_bytes/raw_geo_bytes)*100:.1f}%)")

    print("\n=== Applied Fixes Summary ===")
    for cat, items in fix_log.items():
        print(f"  [{cat}] ({len(items)})")
        for it in items:
            print(f"    - {it}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
