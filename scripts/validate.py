#!/usr/bin/env python3
"""Eurotour zero-dependency regression & integrity validation suite.

Runs with Python 3.10-3.14 stdlib only (no third-party packages).
Exits 0 on pass, 1 on any invariant violation.
"""

from __future__ import annotations

import json
import math
import re
import sys
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent

VALID_CC = {"fr", "de", "ch", "li", "at", "it", "hu"}
ASSET_DIRS = ("css", "js", "data", "vendor", "fonts")
REQUIRED_DOM_IDS = {
    "map",
    "top",
    "guideBtn",
    "vpBtn",
    "themeBtn",
    "todayBtn",
    "fitBtn",
    "strip",
    "cards",
    "pop",
    "sheet",
    "shd",
    "tabs",
    "sbody",
    "gps",
    "gtoast",
    "a2hs",
    "a2t",
    "a2b",
}
REQUIRED_FONTS = (
    "fonts/onest-cyrillic.woff2",
    "fonts/onest-latin-ext.woff2",
    "fonts/onest-latin.woff2",
)
DATA_FILES = (
    "itinerary.json",
    "routes.json",
    "places-extra.json",
    "viewpoints.json",
    "guide.json",
    "basemap.json",
)


class Validator:
    def __init__(self) -> None:
        self.errors: list[str] = []
        self.warnings: list[str] = []
        self.passed: int = 0

    def check(self, cond: bool, msg: str) -> bool:
        if cond:
            self.passed += 1
            return True
        self.errors.append(msg)
        return False

    def fail(self, msg: str) -> None:
        self.errors.append(msg)

    def warn(self, msg: str) -> None:
        self.warnings.append(msg)


# ---------------------------------------------------------------------------
# Geometry & parsing helpers
# ---------------------------------------------------------------------------


def hv(a: list[float] | tuple[float, float], b: list[float] | tuple[float, float]) -> float:
    """Haversine distance in meters between [lat, lng] points."""
    r = 6371000.0
    p1 = math.radians(a[0])
    p2 = math.radians(b[0])
    dp = math.radians(b[0] - a[0])
    dl = math.radians(b[1] - a[1])
    x = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * r * math.asin(math.sqrt(min(1.0, max(0.0, x))))


def in_europe_bbox(pt: Any) -> bool:
    if not isinstance(pt, (list, tuple)) or len(pt) < 2:
        return False
    lat, lng = pt[0], pt[1]
    if not (isinstance(lat, (int, float)) and isinstance(lng, (int, float))):
        return False
    if not (math.isfinite(lat) and math.isfinite(lng)):
        return False
    return 41.0 <= lat <= 52.0 and -2.0 <= lng <= 24.0


def decode_poly5(encoded: str) -> list[list[float]]:
    """Decode a Google Polyline5 string (scale 1e5) into [[lat, lng], ...]."""
    if not isinstance(encoded, str) or not encoded:
        raise ValueError("empty polyline string")
    pts: list[list[float]] = []
    idx = 0
    n = len(encoded)
    lat = 0
    lng = 0
    while idx < n:
        for coord_i in range(2):
            shift = 0
            result = 0
            while True:
                if idx >= n:
                    raise ValueError("truncated polyline5 encoding")
                b = ord(encoded[idx]) - 63
                idx += 1
                if b < 0:
                    raise ValueError(f"invalid polyline5 byte at offset {idx - 1}")
                result |= (b & 0x1F) << shift
                shift += 5
                if b < 0x20:
                    break
            delta = ~(result >> 1) if (result & 1) else (result >> 1)
            if coord_i == 0:
                lat += delta
            else:
                lng += delta
        pts.append([lat / 1e5, lng / 1e5])
    return pts


def poly_length_m(pts: list[list[float]]) -> float:
    return sum(hv(pts[i], pts[i + 1]) for i in range(len(pts) - 1))


def parse_leg_km(text: Any) -> float | None:
    if not isinstance(text, str):
        return None
    m = re.search(r"(\d+(?:[.,]\d+)?)\s*км", text)
    if not m:
        return None
    return float(m.group(1).replace(",", "."))


def parse_leg_min(text: Any) -> int | None:
    if not isinstance(text, str):
        return None
    m_hm = re.search(r"(\d+)\s*ч(?:\s*(\d+))?", text)
    if m_hm:
        hrs = int(m_hm.group(1))
        mins = int(m_hm.group(2)) if m_hm.group(2) else 0
        return hrs * 60 + mins
    m_m = re.search(r"(\d+)\s*мин", text)
    if m_m:
        return int(m_m.group(1))
    return None


def is_external_ref(ref: str) -> bool:
    low = ref.strip().lower()
    return (
        not low
        or low.startswith(("http://", "https://", "//", "data:", "mailto:", "tel:", "blob:", "#"))
    )


# ---------------------------------------------------------------------------
# HTML / JS static inspection helpers
# ---------------------------------------------------------------------------


class ShellHTMLParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.ids: set[str] = set()
        self.inline_handlers: list[tuple[str, str]] = []
        self.local_refs: list[tuple[str, str, str]] = []
        self.has_bundler_template = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        attr_map: dict[str, str] = {}
        for k, v in attrs:
            kl = k.lower()
            val = v or ""
            attr_map[kl] = val
            if kl == "id" and val:
                self.ids.add(val)
            if kl.startswith("on") and len(kl) > 2:
                self.inline_handlers.append((t, kl))
        if t == "template" and attr_map.get("id") == "__bundler_thumbnail":
            self.has_bundler_template = True
        if t == "link" and "href" in attr_map:
            self.local_refs.append(("link", "href", attr_map["href"]))
        if t == "script" and "src" in attr_map:
            self.local_refs.append(("script", "src", attr_map["src"]))


_REGEX_PREV_KEYWORDS = {
    "return",
    "case",
    "throw",
    "in",
    "of",
    "typeof",
    "void",
    "delete",
    "else",
    "do",
    "yield",
    "await",
}
_REGEX_PREV_CHARS = set("=(,[!&|?:;{~+-*%^<>")


def strip_js_comments(src: str) -> str:
    """Strip // and /* */ comments from JS while preserving strings, templates, and regexes."""
    out: list[str] = []
    i = 0
    n = len(src)
    last_sig = ""
    last_word = ""
    tmpl_brace_stack: list[int] = []

    def prev_allows_regex() -> bool:
        if not last_sig:
            return True
        if last_sig in _REGEX_PREV_CHARS:
            return True
        if last_word in _REGEX_PREV_KEYWORDS:
            return True
        return False

    while i < n:
        ch = src[i]
        nxt = src[i + 1] if i + 1 < n else ""

        # Line comment
        if ch == "/" and nxt == "/":
            i += 2
            while i < n and src[i] != "\n":
                i += 1
            continue

        # Block comment
        if ch == "/" and nxt == "*":
            i += 2
            while i + 1 < n and not (src[i] == "*" and src[i + 1] == "/"):
                if src[i] == "\n":
                    out.append("\n")
                i += 1
            i += 2
            out.append(" ")
            continue

        # Regex literal
        if ch == "/" and prev_allows_regex():
            out.append(ch)
            i += 1
            in_class = False
            while i < n:
                c = src[i]
                out.append(c)
                if c == "\\" and i + 1 < n:
                    i += 1
                    out.append(src[i])
                elif c == "[":
                    in_class = True
                elif c == "]":
                    in_class = False
                elif c == "/" and not in_class:
                    i += 1
                    while i < n and src[i].isalpha():
                        out.append(src[i])
                        i += 1
                    break
                elif c == "\n":
                    i += 1
                    break
                i += 1
            last_sig = "/"
            last_word = ""
            continue

        # Single / double quoted string
        if ch in ("'", '"'):
            quote = ch
            out.append(ch)
            i += 1
            while i < n:
                c = src[i]
                out.append(c)
                if c == "\\" and i + 1 < n:
                    i += 1
                    out.append(src[i])
                elif c == quote:
                    i += 1
                    break
                i += 1
            last_sig = quote
            last_word = ""
            continue

        # Template literal
        if ch == "`":
            out.append(ch)
            i += 1
            while i < n:
                c = src[i]
                out.append(c)
                if c == "\\" and i + 1 < n:
                    i += 1
                    out.append(src[i])
                    i += 1
                elif c == "`":
                    i += 1
                    break
                elif c == "$" and i + 1 < n and src[i + 1] == "{":
                    out.append("{")
                    i += 2
                    tmpl_brace_stack.append(1)
                    last_sig = "{"
                    last_word = ""
                    break
                else:
                    i += 1
            else:
                last_sig = "`"
                last_word = ""
            continue

        # Resume template literal after matching '}'
        if tmpl_brace_stack:
            if ch == "{":
                tmpl_brace_stack[-1] += 1
            elif ch == "}":
                tmpl_brace_stack[-1] -= 1
                if tmpl_brace_stack[-1] == 0:
                    tmpl_brace_stack.pop()
                    out.append("}")
                    i += 1
                    while i < n:
                        c = src[i]
                        out.append(c)
                        if c == "\\" and i + 1 < n:
                            i += 1
                            out.append(src[i])
                            i += 1
                        elif c == "`":
                            i += 1
                            break
                        elif c == "$" and i + 1 < n and src[i + 1] == "{":
                            out.append("{")
                            i += 2
                            tmpl_brace_stack.append(1)
                            last_sig = "{"
                            last_word = ""
                            break
                        else:
                            i += 1
                    last_sig = "`"
                    last_word = ""
                    continue

        out.append(ch)
        if ch.isalnum() or ch in ("_", "$"):
            # Read full identifier word
            start = i
            i += 1
            while i < n and (src[i].isalnum() or src[i] in ("_", "$")):
                out.append(src[i])
                i += 1
            last_word = src[start:i]
            last_sig = last_word[-1]
            continue
        if not ch.isspace():
            last_sig = ch
            last_word = ""
        i += 1

    return "".join(out)


def _extract_binding_names(decl_lhs: str) -> list[str]:
    """Extract bound identifier names from simple, object, or array destructuring LHS."""
    s = decl_lhs.strip()
    if not s:
        return []
    if re.fullmatch(r"[A-Za-z_$][\w$]*", s):
        return [s]
    names: list[str] = []
    if s.startswith("{") and s.endswith("}"):
        inner = s[1:-1]
        for part in _split_top_level(inner, ","):
            part = part.strip()
            if not part:
                continue
            if part.startswith("..."):
                names.extend(_extract_binding_names(part[3:]))
                continue
            part = _strip_default_val(part)
            if ":" in part:
                _, rhs = part.split(":", 1)
                names.extend(_extract_binding_names(rhs))
            else:
                names.extend(_extract_binding_names(part))
        return names
    if s.startswith("[") and s.endswith("]"):
        inner = s[1:-1]
        for part in _split_top_level(inner, ","):
            part = part.strip()
            if not part:
                continue
            if part.startswith("..."):
                part = part[3:]
            part = _strip_default_val(part)
            names.extend(_extract_binding_names(part))
        return names
    return names


def _split_top_level(text: str, sep: str = ",") -> list[str]:
    parts: list[str] = []
    cur: list[str] = []
    depth = 0
    in_str: str | None = None
    i = 0
    while i < len(text):
        c = text[i]
        if in_str:
            cur.append(c)
            if c == "\\" and i + 1 < len(text):
                i += 1
                cur.append(text[i])
            elif c == in_str:
                in_str = None
        else:
            if c in ("'", '"', "`"):
                in_str = c
                cur.append(c)
            elif c in "([{":
                depth += 1
                cur.append(c)
            elif c in ")]}":
                depth = max(0, depth - 1)
                cur.append(c)
            elif c == sep and depth == 0:
                parts.append("".join(cur))
                cur = []
            else:
                cur.append(c)
        i += 1
    if cur:
        parts.append("".join(cur))
    return parts


def _strip_default_val(expr: str) -> str:
    depth = 0
    for i, c in enumerate(expr):
        if c in "([{":
            depth += 1
        elif c in ")]}":
            depth = max(0, depth - 1)
        elif c == "=" and depth == 0:
            return expr[:i].strip()
    return expr.strip()


def parse_js_exports(clean_src: str) -> tuple[set[str], list[tuple[str, list[tuple[str, str]]]], list[str]]:
    """Return (direct_exports, reexports[(spec, [(orig, alias)])], star_reexports[spec])."""
    exports: set[str] = set()
    reexports: list[tuple[str, list[tuple[str, str]]]] = []
    star_reexports: list[str] = []

    # export default ...
    if re.search(r"(?:^|[;\n])\s*export\s+default\b", clean_src):
        exports.add("default")

    # export [async] function[*] name
    for m in re.finditer(r"(?:^|[;\n])\s*export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)", clean_src):
        exports.add(m.group(1))

    # export class Name
    for m in re.finditer(r"(?:^|[;\n])\s*export\s+class\s+([A-Za-z_$][\w$]*)", clean_src):
        exports.add(m.group(1))

    # export const/let/var ...
    for m in re.finditer(r"(?:^|[;\n])\s*export\s+(?:const|let|var)\s+", clean_src):
        pos = m.end()
        # Scan until top-level ';' or newline ending statement
        depth = 0
        in_str: str | None = None
        end = pos
        while end < len(clean_src):
            c = clean_src[end]
            if in_str:
                if c == "\\" and end + 1 < len(clean_src):
                    end += 2
                    continue
                if c == in_str:
                    in_str = None
            else:
                if c in ("'", '"', "`"):
                    in_str = c
                elif c in "([{":
                    depth += 1
                elif c in ")]}":
                    depth = max(0, depth - 1)
                elif c == ";" and depth == 0:
                    break
                elif c == "\n" and depth == 0:
                    # Peek next non-space token; stop if next line starts a new export/import/statement
                    rest = clean_src[end + 1 :].lstrip()
                    if re.match(r"(?:export|import|function|async\s+function|class|const|let|var|if|for|while|switch|try|return)\b", rest):
                        break
            end += 1
        decl_body = clean_src[pos:end]
        for declarator in _split_top_level(decl_body, ","):
            lhs = _strip_default_val(declarator)
            for name in _extract_binding_names(lhs):
                exports.add(name)

    # export * as ns from './x.js' / export * from './x.js'
    for m in re.finditer(
        r"""(?:^|[;\n])\s*export\s+\*\s+(?:as\s+([A-Za-z_$][\w$]*)\s+)?from\s*['"]([^'"]+)['"]""",
        clean_src,
    ):
        alias, spec = m.group(1), m.group(2)
        if alias:
            exports.add(alias)
            reexports.append((spec, []))
        else:
            star_reexports.append(spec)

    # export { a, b as c } [from './x.js']
    for m in re.finditer(
        r"""(?:^|[;\n])\s*export\s*\{([^}]*)\}(?:\s*from\s*['"]([^'"]+)['"])?""",
        clean_src,
        re.DOTALL,
    ):
        body, spec = m.group(1), m.group(2)
        pairs: list[tuple[str, str]] = []
        for item in body.split(","):
            item = item.strip()
            if not item:
                continue
            as_m = re.fullmatch(r"([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)", item)
            if as_m:
                orig, alias = as_m.group(1), as_m.group(2)
            else:
                orig = alias = item
            exports.add(alias)
            pairs.append((orig, alias))
        if spec:
            reexports.append((spec, pairs))

    return exports, reexports, star_reexports


def parse_js_imports(clean_src: str) -> list[tuple[str, list[str]]]:
    """Return list of (module_specifier, required_exported_names)."""
    imports: list[tuple[str, list[str]]] = []

    # Side-effect import: import './x.js'
    for m in re.finditer(r"""(?:^|[;\n])\s*import\s*['"]([^'"]+)['"]""", clean_src):
        imports.append((m.group(1), []))

    # Static import with clause: import <clause> from '<spec>'
    for m in re.finditer(
        r"""(?:^|[;\n])\s*import\s+((?:[^;'"]|\n)+?)\s+from\s*['"]([^'"]+)['"]""",
        clean_src,
        re.DOTALL,
    ):
        clause = m.group(1).strip()
        spec = m.group(2)
        # Skip accidental match spanning dynamic import(...)
        if clause.startswith("(") or "\nexport " in clause:
            continue
        needed: list[str] = []

        # Extract { ... } named imports
        brace_m = re.search(r"\{([^}]*)\}", clause, re.DOTALL)
        if brace_m:
            for item in brace_m.group(1).split(","):
                item = item.strip()
                if not item:
                    continue
                as_m = re.fullmatch(r"([A-Za-z_$][\w$]*)\s+as\s+[A-Za-z_$][\w$]*", item)
                needed.append(as_m.group(1) if as_m else item)
            rest = (clause[: brace_m.start()] + clause[brace_m.end() :]).strip().strip(",").strip()
        else:
            rest = clause

        # Namespace import (* as ns) requires no single named symbol, only valid module
        if rest:
            for part in rest.split(","):
                p = part.strip()
                if not p or p.startswith("*"):
                    continue
                if re.fullmatch(r"[A-Za-z_$][\w$]*", p):
                    needed.append("default")

        imports.append((spec, needed))

    return imports


# ---------------------------------------------------------------------------
# Section A: Asset, PWA & CI Sync
# ---------------------------------------------------------------------------


def validate_section_a(v: Validator) -> None:
    # 1. sw.js SHELL <-> disk sync
    sw_path = ROOT / "sw.js"
    if not v.check(sw_path.is_file(), "A: Missing sw.js"):
        return
    sw_text = sw_path.read_text(encoding="utf-8")

    vm = re.search(r"""const\s+V\s*=\s*['"]([^'"]+)['"]""", sw_text)
    v.check(
        bool(vm and re.fullmatch(r"eurotour-shell-v(\d+)", vm.group(1)) and int(vm.group(1).split("-v")[1]) >= 14),
        f"A: sw.js cache version V must be eurotour-shell-v14+, got {vm.group(1) if vm else None!r}",
    )

    sm = re.search(r"const\s+SHELL\s*=\s*\[(.*?)\]", sw_text, re.DOTALL)
    shell_entries: list[str] = []
    if v.check(sm is not None, "A: Could not locate const SHELL = [...] in sw.js"):
        shell_entries = re.findall(r"""['"]([^'"]+)['"]""", sm.group(1))
        v.check(len(shell_entries) == len(set(shell_entries)), "A: Duplicate entries in sw.js SHELL")
        for entry in shell_entries:
            v.check(entry.startswith("./"), f"A: sw.js SHELL entry must be relative './': {entry!r}")
            if entry != "./":
                target = ROOT / entry[2:]
                v.check(target.is_file(), f"A: sw.js SHELL entry missing on disk: {entry}")

    shell_set = set(shell_entries)
    for folder in ASSET_DIRS:
        dpath = ROOT / folder
        if not v.check(dpath.is_dir(), f"A: Missing asset directory {folder}/"):
            continue
        files = [
            p for p in sorted(dpath.rglob("*"))
            if p.is_file() and not p.name.startswith(".") and p.name != "Thumbs.db"
        ]
        v.check(len(files) > 0, f"A: Asset directory {folder}/ is empty")
        for fp in files:
            rel = "./" + fp.relative_to(ROOT).as_posix()
            v.check(rel in shell_set, f"A: Asset file {rel} is NOT listed in sw.js SHELL")

    # Verify strict cache-first tiles in sw.js (no SWR background refetch on tile hit)
    v.check(
        "if (hit) return hit;" in sw_text or "if(hit)return hit" in sw_text,
        "A: sw.js tile handler should return cached tile hits immediately (strict cache-first)",
    )

    # 2. index.html refs, DOM IDs, zero inline on*=
    idx_path = ROOT / "index.html"
    if v.check(idx_path.is_file(), "A: Missing index.html"):
        idx_text = idx_path.read_text(encoding="utf-8")
        parser = ShellHTMLParser()
        parser.feed(idx_text)
        missing_ids = sorted(REQUIRED_DOM_IDS - parser.ids)
        v.check(not missing_ids, f"A: index.html missing required DOM IDs: {missing_ids}")
        v.check(
            not parser.inline_handlers,
            f"A: index.html contains forbidden inline event attributes: {parser.inline_handlers}",
        )
        v.check(
            not parser.has_bundler_template,
            "A: index.html still contains dead <template id=\"__bundler_thumbnail\">",
        )
        for tag, attr, ref in parser.local_refs:
            if is_external_ref(ref):
                continue
            clean_ref = ref.split("?", 1)[0].split("#", 1)[0]
            v.check(
                not clean_ref.startswith("/"),
                f"A: index.html <{tag} {attr}=\"{ref}\"> must use relative path (no leading '/')",
            )
            if not clean_ref.startswith("/"):
                resolved = (ROOT / clean_ref).resolve()
                v.check(
                    resolved.is_file(),
                    f"A: index.html <{tag} {attr}=\"{ref}\"> target missing on disk",
                )

    # 3. CSS local url() refs & hygiene
    css_dir = ROOT / "css"
    if css_dir.is_dir():
        css_all = ""
        for css_file in sorted(css_dir.glob("*.css")):
            text = css_file.read_text(encoding="utf-8")
            css_all += "\n" + text
            for m in re.finditer(r"""url\(\s*(['"]?)([^)'"]+)\1\s*\)""", text):
                ref = m.group(2).strip()
                if is_external_ref(ref):
                    continue
                clean_ref = ref.split("?", 1)[0].split("#", 1)[0]
                v.check(
                    not clean_ref.startswith("/"),
                    f"A: {css_file.relative_to(ROOT).as_posix()} url({ref}) must be relative (no leading '/')",
                )
                if not clean_ref.startswith("/"):
                    resolved = (css_file.parent / clean_ref).resolve()
                    v.check(
                        resolved.is_file(),
                        f"A: {css_file.relative_to(ROOT).as_posix()} url({ref}) target missing on disk",
                    )
        v.check("var(--sat" in css_all, "A: css/*.css does not read var(--sat) for Android safe-area inset")
        for dead in ("--c-rs", "--c-ba", "--c-me"):
            v.check(dead not in css_all, f"A: css/*.css still contains legacy Balkan token {dead}")
        v.check(not re.search(r"\.cdot\b", css_all), "A: css/*.css still contains dead .cdot selector")

    # 4. Binary fonts & vendored Leaflet hygiene
    for rel_font in REQUIRED_FONTS:
        fp = ROOT / rel_font
        if v.check(fp.is_file(), f"A: Missing font file {rel_font}"):
            magic = fp.read_bytes()[:4]
            v.check(magic == b"wOF2", f"A: {rel_font} invalid WOFF2 magic bytes: {magic!r}")

    lf_js = ROOT / "vendor" / "leaflet.min.js"
    if v.check(lf_js.is_file(), "A: Missing vendor/leaflet.min.js"):
        lf_js_text = lf_js.read_text(encoding="utf-8", errors="replace")
        v.check(
            "sourceMappingURL" not in lf_js_text,
            "A: vendor/leaflet.min.js still contains sourceMappingURL comment",
        )

    lf_css = ROOT / "vendor" / "leaflet.min.css"
    if v.check(lf_css.is_file(), "A: Missing vendor/leaflet.min.css"):
        lf_css_text = lf_css.read_text(encoding="utf-8", errors="replace")
        png_uris = re.findall(r"data:image/png;base64,[A-Za-z0-9+/=]+", lf_css_text)
        bloated = [u for u in png_uris if len(u) > 500 or "c2pa" in u.lower()]
        v.check(
            not bloated,
            f"A: vendor/leaflet.min.css still contains {len(bloated)} bloated PNG data URI(s)",
        )

    # 5. .github/workflows/android.yml sync
    wf_path = ROOT / ".github" / "workflows" / "android.yml"
    if v.check(wf_path.is_file(), "A: Missing .github/workflows/android.yml"):
        wf_text = wf_path.read_text(encoding="utf-8")
        site_lines = [ln for ln in wf_text.splitlines() if "_site/" in ln and "cp " in ln]
        apk_lines = [ln for ln in wf_text.splitlines() if "assets/www/" in ln and "cp " in ln]
        v.check(bool(site_lines), "A: android.yml missing copy step into _site/")
        v.check(bool(apk_lines), "A: android.yml missing copy step into assets/www/")
        for label, lines in (("_site/", site_lines), ("assets/www/", apk_lines)):
            joined = " ".join(lines)
            for folder in ASSET_DIRS:
                v.check(
                    bool(re.search(rf"\b{re.escape(folder)}\b", joined)),
                    f"A: android.yml copy into {label} missing folder '{folder}'",
                )
        v.check("font/woff2" in wf_text, "A: android.yml MainActivity.mime() missing 'font/woff2'")
        v.check("window.EurotourBack" in wf_text, "A: android.yml MainActivity.onBackPressed() missing 'window.EurotourBack'")
        v.check("scripts/validate.py" in wf_text, "A: android.yml missing CI validation step running scripts/validate.py")
        v.check("node --check" in wf_text, "A: android.yml missing JS syntax check (node --check)")
        val_pos = wf_text.find("scripts/validate.py")
        gradle_pos = wf_text.find("gradle assembleRelease")
        if val_pos >= 0 and gradle_pos >= 0:
            v.check(val_pos < gradle_pos, "A: android.yml must run scripts/validate.py BEFORE gradle assembleRelease")


# ---------------------------------------------------------------------------
# Section B: JS Module Integrity
# ---------------------------------------------------------------------------


def validate_section_b(v: Validator) -> None:
    js_dir = ROOT / "js"
    if not v.check(js_dir.is_dir(), "B: Missing js/ directory"):
        return
    js_files = sorted(js_dir.glob("*.js"))
    if not v.check(len(js_files) >= 12, f"B: Expected >= 12 JS modules in js/, found {len(js_files)}"):
        return

    clean_sources: dict[Path, str] = {}
    exports_map: dict[Path, set[str]] = {}
    reexports_map: dict[Path, list[tuple[str, list[tuple[str, str]]]]] = {}
    star_reexports_map: dict[Path, list[str]] = {}
    imports_map: dict[Path, list[tuple[str, list[str]]]] = {}

    for fp in js_files:
        raw = fp.read_text(encoding="utf-8")
        clean = strip_js_comments(raw)
        clean_sources[fp.resolve()] = clean
        ex, rex, star = parse_js_exports(clean)
        exports_map[fp.resolve()] = ex
        reexports_map[fp.resolve()] = rex
        star_reexports_map[fp.resolve()] = star
        imports_map[fp.resolve()] = parse_js_imports(clean)

    # Resolve export * from './...' transitively
    changed = True
    iters = 0
    while changed and iters < 20:
        changed = False
        iters += 1
        for fp, specs in star_reexports_map.items():
            for spec in specs:
                if not spec.startswith(("./", "../")):
                    continue
                target = (fp.parent / spec).resolve()
                if target in exports_map:
                    before = len(exports_map[fp])
                    exports_map[fp].update(exports_map[target] - {"default"})
                    if len(exports_map[fp]) > before:
                        changed = True

    # Build adjacency graph & verify every import and re-export
    graph: dict[Path, list[Path]] = {fp.resolve(): [] for fp in js_files}

    for fp in js_files:
        rfp = fp.resolve()
        rel = fp.relative_to(ROOT).as_posix()

        # Check imports
        for spec, needed in imports_map[rfp]:
            if not v.check(
                spec.startswith(("./", "../")),
                f"B: {rel} imports non-relative specifier {spec!r}",
            ):
                continue
            target = (rfp.parent / spec).resolve()
            if not v.check(target.is_file(), f"B: {rel} imports missing file {spec!r}"):
                continue
            v.check(target != rfp, f"B: {rel} imports itself ({spec!r})")
            graph[rfp].append(target)
            if target in exports_map:
                for sym in needed:
                    v.check(
                        sym in exports_map[target],
                        f"B: {rel} imports {sym!r} from {spec!r}, but {target.name} does not export it",
                    )

        # Check re-exports
        for spec, pairs in reexports_map[rfp]:
            if not v.check(spec.startswith(("./", "../")), f"B: {rel} re-exports non-relative {spec!r}"):
                continue
            target = (rfp.parent / spec).resolve()
            if not v.check(target.is_file(), f"B: {rel} re-exports missing file {spec!r}"):
                continue
            graph[rfp].append(target)
            if target in exports_map:
                for orig, _alias in pairs:
                    v.check(
                        orig in exports_map[target],
                        f"B: {rel} re-exports {orig!r} from {spec!r}, but {target.name} does not export it",
                    )

        for spec in star_reexports_map[rfp]:
            if not v.check(spec.startswith(("./", "../")), f"B: {rel} export * non-relative {spec!r}"):
                continue
            target = (rfp.parent / spec).resolve()
            if v.check(target.is_file(), f"B: {rel} export * missing file {spec!r}"):
                graph[rfp].append(target)

        # Check no dead clipRange / CTRY references remain
        clean = clean_sources[rfp]
        v.check(not re.search(r"\bclipRange\b", clean), f"B: {rel} still references dead symbol 'clipRange'")
        v.check(not re.search(r"\bCTRY\b", clean), f"B: {rel} still references dead symbol 'CTRY'")

    # Cycle detection (DFS 3-color)
    state: dict[Path, int] = {}  # 0=unvisited, 1=visiting, 2=done
    reported_cycles: set[tuple[str, ...]] = set()

    def dfs(node: Path, stack: list[Path]) -> None:
        state[node] = 1
        stack.append(node)
        for nxt in graph.get(node, []):
            st = state.get(nxt, 0)
            if st == 1:
                cyc = stack[stack.index(nxt) :] + [nxt]
                key = tuple(p.name for p in cyc)
                if key not in reported_cycles:
                    reported_cycles.add(key)
                    v.fail(f"B: Circular ES module import detected: {' -> '.join(key)}")
            elif st == 0 and nxt in graph:
                dfs(nxt, stack)
        stack.pop()
        state[node] = 2

    for node in sorted(graph):
        if state.get(node, 0) == 0:
            dfs(node, [])
    if not reported_cycles:
        v.check(True, "B: No circular ES module imports")

    # window.EurotourBack defined in js/main.js
    main_js = (js_dir / "main.js").resolve()
    if v.check(main_js in clean_sources, "B: Missing js/main.js"):
        v.check(
            bool(re.search(r"\bwindow\.EurotourBack\s*=", clean_sources[main_js])),
            "B: js/main.js must define window.EurotourBack = ...",
        )


# ---------------------------------------------------------------------------
# Section C & D: Data Schema, Referential Integrity & Transport Invariants
# ---------------------------------------------------------------------------


def load_json_files(v: Validator) -> dict[str, Any]:
    loaded: dict[str, Any] = {}
    data_dir = ROOT / "data"
    if not v.check(data_dir.is_dir(), "C: Missing data/ directory"):
        return loaded
    for fname in DATA_FILES:
        fp = data_dir / fname
        if not v.check(fp.is_file(), f"C: Missing data/{fname}"):
            continue
        try:
            loaded[fname] = json.loads(fp.read_text(encoding="utf-8"))
            v.check(True, f"C: Parsed data/{fname}")
        except json.JSONDecodeError as exc:
            v.fail(f"C: Invalid JSON in data/{fname}: {exc}")
    return loaded


def validate_sections_c_and_d(v: Validator) -> None:
    data = load_json_files(v)
    if len(data) < len(DATA_FILES):
        return

    itin = data["itinerary.json"]
    routes_doc = data["routes.json"]
    extra = data["places-extra.json"]
    vp_doc = data["viewpoints.json"]
    guide = data["guide.json"]
    basemap = data["basemap.json"]

    # --- C1. itinerary.json ---
    for req_key in ("B", "DAYPLAN", "NAME", "PARK", "PLACE_CC", "MVD", "TRN_DAY", "L_END", "AIR_IN", "AIR_OUT"):
        v.check(req_key in itin, f"C: itinerary.json missing key {req_key!r}")
    if "B" not in itin or "DAYPLAN" not in itin:
        return

    bases: list[dict[str, Any]] = itin["B"]
    dayplan: dict[str, dict[str, Any]] = itin["DAYPLAN"]

    v.check(isinstance(bases, list) and len(bases) == 9, f"C: Expected 9 bases in B, got {len(bases)}")
    v.check(isinstance(dayplan, dict) and len(dayplan) == 20, f"C: Expected 20 days in DAYPLAN, got {len(dayplan)}")

    all_places: set[str] = set()
    place_coords: dict[str, list[float]] = {}
    for bi, b in enumerate(bases):
        v.check(in_europe_bbox(b.get("ll")), f"C: B[{bi}] ({b.get('n')}) ll out of Europe bbox: {b.get('ll')}")
        v.check(b.get("cc") in VALID_CC, f"C: B[{bi}] ({b.get('n')}) invalid cc: {b.get('cc')!r}")
        for kind in ("pl", "en"):
            for item in b.get(kind, []):
                if not v.check(isinstance(item, list) and len(item) >= 3, f"C: B[{bi}].{kind} malformed entry: {item!r}"):
                    continue
                pname, pll = item[0], [item[1], item[2]]
                all_places.add(pname)
                place_coords[pname] = pll
                v.check(in_europe_bbox(pll), f"C: Place {pname!r} ll out of Europe bbox: {pll}")

    v.check(len(all_places) == 162, f"C: Expected 162 unique places in B, got {len(all_places)}")

    # PLACE_CC check
    place_cc: dict[str, str] = itin.get("PLACE_CC", {})
    missing_cc = sorted(all_places - set(place_cc.keys()))
    orphan_cc = sorted(set(place_cc.keys()) - all_places)
    v.check(not missing_cc, f"C: PLACE_CC missing {len(missing_cc)} places: {missing_cc[:5]}")
    v.check(not orphan_cc, f"C: PLACE_CC has {len(orphan_cc)} orphan keys: {orphan_cc[:5]}")
    bad_cc = [(k, c) for k, c in place_cc.items() if c not in VALID_CC]
    v.check(not bad_cc, f"C: PLACE_CC invalid ISO2 codes: {bad_cc[:5]}")

    # DAYPLAN stop resolution
    unresolved_stops: list[tuple[str, str]] = []
    for d, dp in dayplan.items():
        for raw_stop in dp.get("s", []):
            if raw_stop.startswith("@"):
                idx_str = raw_stop[1:]
                ok = idx_str.isdigit() and 0 <= int(idx_str) < len(bases)
                if not ok:
                    unresolved_stops.append((d, raw_stop))
            else:
                name = raw_stop[1:] if raw_stop.startswith("~") else raw_stop
                if name not in all_places:
                    unresolved_stops.append((d, raw_stop))
    v.check(not unresolved_stops, f"C: Unresolved DAYPLAN stops ({len(unresolved_stops)}): {unresolved_stops[:8]}")

    # AIR_IN / AIR_OUT / MVD / L_END
    v.check(in_europe_bbox(itin.get("AIR_IN")), f"C: AIR_IN out of Europe bbox: {itin.get('AIR_IN')}")
    v.check(in_europe_bbox(itin.get("AIR_OUT")), f"C: AIR_OUT out of Europe bbox: {itin.get('AIR_OUT')}")

    mvd = itin.get("MVD", [])
    expected_mvd = [b["days"][0]["d"] for b in bases[1:]]
    v.check(list(mvd) == expected_mvd, f"C: MVD {mvd} does not match B[1..8].days[0] {expected_mvd}")

    l_end = itin.get("L_END", {})
    l_end_leg = l_end.get("leg", {}) if isinstance(l_end, dict) else {}
    v.check(
        l_end_leg.get("bus") == 1 and not l_end_leg.get("trn"),
        f"D: L_END.leg must have bus=1 and trn=0 (8.02 is bus, not train), got {l_end_leg!r}",
    )

    # --- C2. places-extra.json & referential integrity ---
    for req_key in ("DESC", "PRICE", "MAPS_URL", "SITE", "SITE_LABEL", "TICKET", "PARK_INFO", "PARK_DATA", "MENU"):
        v.check(req_key in extra, f"C: places-extra.json missing key {req_key!r}")

    for full_tbl_name in ("DESC", "PRICE", "MAPS_URL"):
        tbl = extra.get(full_tbl_name, {})
        missing = sorted(all_places - set(tbl.keys()))
        orphans = sorted(set(tbl.keys()) - all_places)
        v.check(not missing, f"C: {full_tbl_name} missing {len(missing)} places: {missing[:5]}")
        v.check(not orphans, f"C: {full_tbl_name} has {len(orphans)} orphan keys: {orphans[:5]}")

    orphan_tables = [
        ("NAME", itin.get("NAME", {})),
        ("PARK", itin.get("PARK", {})),
        ("PARK_INFO", extra.get("PARK_INFO", {})),
        ("PARK_DATA", extra.get("PARK_DATA", {})),
        ("MENU", extra.get("MENU", {})),
        ("TICKET", extra.get("TICKET", {})),
        ("SITE", extra.get("SITE", {})),
        ("SITE_LABEL", extra.get("SITE_LABEL", {})),
    ]
    for tname, tbl in orphan_tables:
        orphans = sorted(set(tbl.keys()) - all_places)
        v.check(not orphans, f"C: {tname} has {len(orphans)} orphan keys: {orphans[:5]}")

    # --- C3. viewpoints.json ---
    vps = vp_doc.get("VIEWPOINTS")
    if v.check(isinstance(vps, dict), "C: viewpoints.json missing VIEWPOINTS object"):
        v.check(len(vps) == 12, f"C: Expected 12 car days in VIEWPOINTS, got {len(vps)}")
        vp_total = 0
        vp_ids: set[str] = set()
        for d, items in vps.items():
            v.check(d in dayplan, f"C: VIEWPOINTS day {d!r} not in DAYPLAN")
            for item in items:
                vp_total += 1
                vid = item.get("id")
                v.check(bool(vid) and vid not in vp_ids, f"C: VIEWPOINTS duplicate/missing id: {vid!r}")
                if vid:
                    vp_ids.add(vid)
                v.check(in_europe_bbox(item.get("ll")), f"C: VIEWPOINTS {vid} ll out of Europe bbox: {item.get('ll')}")
                v.check(item.get("cc") in VALID_CC, f"C: VIEWPOINTS {vid} invalid cc: {item.get('cc')!r}")
        v.check(vp_total == 52, f"C: Expected 52 viewpoints total, got {vp_total}")

    # --- C4. guide.json & basemap.json ---
    for req_key in ("BORDER", "HNOTE", "AM_MAP", "TM_MAP", "BK", "CHECKLIST", "GUIDE_SECS"):
        v.check(req_key in guide and bool(guide[req_key]), f"C: guide.json missing/empty key {req_key!r}")
    for req_key in ("land", "lakes", "rivers"):
        v.check(
            isinstance(basemap.get(req_key), list) and len(basemap[req_key]) > 0,
            f"C: basemap.json missing/empty list {req_key!r}",
        )

    # --- C5. routes.json schema, polylines, dedup & country splits ---
    for req_key in ("version", "encoding", "polylines", "routes", "dayr", "stripGrad", "walk", "lift", "legl", "xfer", "elev"):
        v.check(req_key in routes_doc, f"C: routes.json missing key {req_key!r}")
    if not all(k in routes_doc for k in ("polylines", "routes", "dayr", "walk", "lift", "xfer", "elev")):
        return

    v.check(routes_doc["version"] == 1, f"C: routes.json version expected 1, got {routes_doc['version']!r}")
    v.check(routes_doc["encoding"] == "polyline5", f"C: routes.json encoding expected 'polyline5', got {routes_doc['encoding']!r}")

    polylines: dict[str, str] = routes_doc["polylines"]
    routes_arr: list[dict[str, Any]] = routes_doc["routes"]
    dayr: dict[str, dict[str, Any]] = routes_doc["dayr"]
    strip_grad: dict[str, list[Any]] = routes_doc["stripGrad"]
    walks: list[dict[str, Any]] = routes_doc["walk"]
    lifts: list[dict[str, Any]] = routes_doc["lift"]
    legl: dict[str, list[dict[str, Any]]] = routes_doc["legl"]
    xfer: dict[str, list[dict[str, Any]]] = routes_doc["xfer"]
    elev: dict[str, dict[str, Any]] = routes_doc["elev"]

    v.check(len(routes_arr) == 9, f"C: Expected 9 routes in routes.json, got {len(routes_arr)}")
    v.check(len(dayr) == 20, f"C: Expected 20 days in dayr, got {len(dayr)}")
    v.check(len(strip_grad) == 20, f"C: Expected 20 days in stripGrad, got {len(strip_grad)}")
    v.check(len(lifts) == 17, f"C: Expected 17 lifts in routes.json, got {len(lifts)}")
    v.check(len(walks) == 31, f"C: Expected 31 walks in routes.json, got {len(walks)}")

    # Decode all polylines & verify zero duplicates
    decoded_polys: dict[str, list[list[float]]] = {}
    seen_encoded: dict[str, str] = {}
    seen_geom: dict[tuple[tuple[int, int], ...], str] = {}

    for ref, enc in polylines.items():
        if enc in seen_encoded:
            v.fail(f"C: Duplicate polyline encoding in routes.json: {ref!r} duplicates {seen_encoded[enc]!r}")
        else:
            seen_encoded[enc] = ref
        try:
            pts = decode_poly5(enc)
        except ValueError as exc:
            v.fail(f"C: polylines[{ref!r}] Polyline5 decode failed: {exc}")
            continue
        if not v.check(len(pts) >= 2, f"C: polylines[{ref!r}] has < 2 points ({len(pts)})"):
            continue
        bad_pts = [pt for pt in pts if not in_europe_bbox(pt)]
        v.check(not bad_pts, f"C: polylines[{ref!r}] has {len(bad_pts)} point(s) outside Europe bbox, e.g. {bad_pts[:2]}")
        geom_key = tuple((round(pt[0] * 1e5), round(pt[1] * 1e5)) for pt in pts)
        if geom_key in seen_geom:
            v.fail(f"C: Duplicate decoded polyline geometry in routes.json: {ref!r} duplicates {seen_geom[geom_key]!r}")
        else:
            seen_geom[geom_key] = ref
        decoded_polys[ref] = pts

    def check_seg_list(owner: str, segs: Any) -> None:
        if not v.check(isinstance(segs, list), f"C: {owner}.s must be a list"):
            return
        for si, seg in enumerate(segs):
            ref = seg.get("ref")
            if not v.check(ref in decoded_polys, f"C: {owner}.s[{si}] references unknown polyline {ref!r}"):
                continue
            pts = decoded_polys[ref]
            n_pts = len(pts)
            cs = seg.get("cs")
            if not v.check(isinstance(cs, list) and len(cs) > 0, f"C: {owner}.s[{si}] missing/empty cs country segments"):
                continue
            prev_end: int | None = None
            for ci, entry in enumerate(cs):
                if not v.check(isinstance(entry, list) and len(entry) == 3, f"C: {owner}.s[{si}].cs[{ci}] malformed: {entry!r}"):
                    continue
                cc, a, b = entry
                v.check(cc in VALID_CC, f"C: {owner}.s[{si}].cs[{ci}] invalid country code {cc!r}")
                v.check(
                    isinstance(a, int) and isinstance(b, int) and 0 <= a <= b < n_pts,
                    f"C: {owner}.s[{si}].cs[{ci}] invalid index range [{a}, {b}] for len={n_pts}",
                )
                if prev_end is None:
                    v.check(a == 0, f"C: {owner}.s[{si}].cs[0] must start at 0, got {a}")
                else:
                    v.check(
                        a in (prev_end, prev_end + 1),
                        f"C: {owner}.s[{si}].cs[{ci}] gap/overlap between prev_end={prev_end} and a={a}",
                    )
                prev_end = b
            if prev_end is not None:
                v.check(
                    prev_end == n_pts - 1,
                    f"C: {owner}.s[{si}].cs must end at {n_pts - 1}, got {prev_end}",
                )

    for ri, r_obj in enumerate(routes_arr):
        check_seg_list(f"routes[{ri}]", r_obj.get("s"))
        for xi, xf_ll in enumerate(r_obj.get("xf", [])):
            v.check(in_europe_bbox(xf_ll), f"C: routes[{ri}].xf[{xi}] out of Europe bbox: {xf_ll}")

    for d in dayplan:
        v.check(d in dayr, f"C: dayr missing day {d!r}")
        if d in dayr:
            check_seg_list(f"dayr[{d}]", dayr[d].get("s"))
        v.check(d in strip_grad, f"C: stripGrad missing day {d!r}")
        if d in strip_grad:
            sg = strip_grad[d]
            if v.check(isinstance(sg, list) and len(sg) > 0, f"C: stripGrad[{d}] empty"):
                ratio_sum = 0.0
                for item in sg:
                    v.check(
                        isinstance(item, list) and len(item) == 2 and item[0] in VALID_CC and isinstance(item[1], (int, float)) and item[1] > 0,
                        f"C: stripGrad[{d}] malformed entry {item!r}",
                    )
                    if isinstance(item, list) and len(item) == 2 and isinstance(item[1], (int, float)):
                        ratio_sum += item[1]
                v.check(0.95 <= ratio_sum <= 1.05, f"C: stripGrad[{d}] ratio sum={ratio_sum:.3f} not ~1.0")

    # Decode lifts and validate Lift Schema & Snap (D)
    decoded_lifts: list[tuple[int, dict[str, Any], list[list[float]]]] = []
    for li, lf in enumerate(lifts):
        v.check(lf.get("d") in dayplan, f"D: lift[{li}] invalid day {lf.get('d')!r}")
        v.check(lf.get("s") in all_places, f"D: lift[{li}] stop s={lf.get('s')!r} not in B places")
        t_str = lf.get("t")
        v.check(isinstance(t_str, str) and bool(t_str.strip()), f"D: lift[{li}] empty duration t")
        if isinstance(t_str, str):
            v.check(
                "↓" not in t_str and "↑" not in t_str,
                f"D: lift[{li}] ({lf.get('n')}) must not bake arrows into t: {t_str!r}",
            )
        up_val = lf.get("up")
        dn_val = lf.get("dn")
        has_up = isinstance(up_val, (int, float)) and up_val > 0
        has_dn = isinstance(dn_val, (int, float)) and dn_val > 0
        v.check(
            has_up or has_dn,
            f"D: lift[{li}] ({lf.get('n')}) must have structured up > 0 OR dn > 0 (got up={up_val!r}, dn={dn_val!r})",
        )
        v.check(lf.get("cc") in VALID_CC, f"D: lift[{li}] invalid cc {lf.get('cc')!r}")
        try:
            pts = decode_poly5(lf.get("poly", ""))
        except ValueError as exc:
            v.fail(f"D: lift[{li}] invalid Polyline5: {exc}")
            continue
        v.check(len(pts) >= 2, f"D: lift[{li}] polyline has < 2 points")
        v.check(all(in_europe_bbox(pt) for pt in pts), f"D: lift[{li}] polyline point out of Europe bbox")
        if "p" in lf and lf["p"] is not None:
            v.check(in_europe_bbox(lf["p"]), f"D: lift[{li}] parking p out of Europe bbox")
            dist_p = hv(lf["p"], pts[0])
            v.check(
                dist_p <= 80.0,
                f"D: lift[{li}] ({lf.get('n')}) parking p is {dist_p:.1f} m from c[0] (limit <= 80 m)",
            )
        decoded_lifts.append((li, lf, pts))

    # Decode walks and validate Walk Snap & Quality (D)
    for wi, wk in enumerate(walks):
        v.check(wk.get("d") in dayplan, f"D: walk[{wi}] invalid day {wk.get('d')!r}")
        v.check(wk.get("cc") in VALID_CC, f"D: walk[{wi}] invalid cc {wk.get('cc')!r}")
        try:
            pts = decode_poly5(wk.get("poly", ""))
        except ValueError as exc:
            v.fail(f"D: walk[{wi}] invalid Polyline5: {exc}")
            continue
        v.check(len(pts) >= 2, f"D: walk[{wi}] polyline has < 2 points")
        v.check(all(in_europe_bbox(pt) for pt in pts), f"D: walk[{wi}] polyline point out of Europe bbox")
        v.check(poly_length_m(pts) > 20.0, f"D: walk[{wi}] has near-zero length")
        if "p" in wk and wk["p"] is not None:
            v.check(in_europe_bbox(wk["p"]), f"D: walk[{wi}] parking p out of Europe bbox")
            dist_p = hv(wk["p"], pts[0])
            v.check(
                dist_p <= 80.0,
                f"D: walk[{wi}] (day {wk.get('d')}) parking p is {dist_p:.1f} m from c[0] (limit <= 80 m)",
            )

    # Validate legl & xfer coordinates/cc
    for d, items in legl.items():
        v.check(d in dayplan, f"C: legl day {d!r} not in DAYPLAN")
        for li, item in enumerate(items):
            v.check(in_europe_bbox(item.get("ll")), f"C: legl[{d}][{li}] ll out of Europe bbox")
            v.check(item.get("cc") in VALID_CC, f"C: legl[{d}][{li}] invalid cc {item.get('cc')!r}")

    for d, items in xfer.items():
        v.check(d in dayplan, f"C: xfer day {d!r} not in DAYPLAN")
        for xi, item in enumerate(items):
            v.check(in_europe_bbox(item.get("ll")), f"C: xfer[{d}][{xi}] ll out of Europe bbox")
            v.check(item.get("cc") in VALID_CC, f"C: xfer[{d}][{xi}] invalid cc {item.get('cc')!r}")

    # --- D1. Junction Symmetry & D2. XFER Endpoint Snap ---
    for d, dp in dayplan.items():
        d_segs = [
            (si, seg, decoded_polys[seg["ref"]])
            for si, seg in enumerate(dayr.get(d, {}).get("s", []))
            if seg.get("ref") in decoded_polys
        ]
        d_lifts = [(li, lf, pts) for li, lf, pts in decoded_lifts if lf.get("d") == d]
        d_xfers = xfer.get(d, [])
        mode = dp.get("mode")

        # 1a. Adjacent dayr.s[i] <-> dayr.s[i+1]
        for i in range(len(d_segs) - 1):
            si_a, seg_a, pts_a = d_segs[i]
            si_b, seg_b, pts_b = d_segs[i + 1]
            dist = hv(pts_a[-1], pts_b[0])
            if dist < 250.0:
                v.check(
                    seg_a.get("te") == 1 and seg_b.get("ts") == 1,
                    f"D: Junction {d} dayr.s[{si_a}]->s[{si_b}] ({dist:.0f} m) missing te:1/ts:1 "
                    f"(got te={seg_a.get('te')}, ts={seg_b.get('ts')})",
                )
                near_xf = min(
                    (min(hv(pts_a[-1], x["ll"]), hv(pts_b[0], x["ll"])) for x in d_xfers),
                    default=999999.0,
                )
                v.check(
                    near_xf < 250.0,
                    f"D: Junction {d} dayr.s[{si_a}]->s[{si_b}] ({dist:.0f} m) has no xfer within 250 m (nearest {near_xf:.0f} m)",
                )

        # 1b. Same-day lift[i] <-> lift[j]
        for i in range(len(d_lifts)):
            for j in range(len(d_lifts)):
                if i == j:
                    continue
                li_a, lf_a, pts_a = d_lifts[i]
                li_b, lf_b, pts_b = d_lifts[j]
                dist = hv(pts_a[-1], pts_b[0])
                if dist < 250.0:
                    v.check(
                        lf_a.get("te") == 1 and lf_b.get("ts") == 1,
                        f"D: Junction {d} lift[{li_a}]->lift[{li_b}] ({dist:.0f} m) missing te:1/ts:1 "
                        f"(got te={lf_a.get('te')}, ts={lf_b.get('ts')})",
                    )
                    near_xf = min(
                        (min(hv(pts_a[-1], x["ll"]), hv(pts_b[0], x["ll"])) for x in d_xfers),
                        default=999999.0,
                    )
                    v.check(
                        near_xf < 250.0,
                        f"D: Junction {d} lift[{li_a}]->lift[{li_b}] ({dist:.0f} m) has no xfer within 250 m (nearest {near_xf:.0f} m)",
                    )

        # 1c. Same-day lift <-> dayr.s
        for li, lf, lpts in d_lifts:
            for si, seg, spts in d_segs:
                for l_end, l_pt, l_flag in (("start", lpts[0], "ts"), ("end", lpts[-1], "te")):
                    for s_end, s_pt, s_flag in (("start", spts[0], "ts"), ("end", spts[-1], "te")):
                        # Car driving route (mode != 'trn') ending at base-station parking next to lift start (e.g. 26.01 Congressgarage)
                        if mode != "trn" and l_end == "start" and s_end == "end":
                            continue
                        dist = hv(l_pt, s_pt)
                        if dist < 250.0:
                            v.check(
                                lf.get(l_flag) == 1 and seg.get(s_flag) == 1,
                                f"D: Junction {d} lift[{li}].{l_end}<->dayr.s[{si}].{s_end} ({dist:.0f} m) "
                                f"missing {l_flag}:1/{s_flag}:1 (got {lf.get(l_flag)}/{seg.get(s_flag)})",
                            )
                            near_xf = min(
                                (min(hv(l_pt, x["ll"]), hv(s_pt, x["ll"])) for x in d_xfers),
                                default=999999.0,
                            )
                            v.check(
                                near_xf < 250.0,
                                f"D: Junction {d} lift[{li}].{l_end}<->dayr.s[{si}].{s_end} ({dist:.0f} m) "
                                f"has no xfer within 250 m (nearest {near_xf:.0f} m)",
                            )

        # 2a. XFER[day] Endpoint Snap <= 60 m + trim-flag symmetry
        endpoints: list[tuple[str, list[float], Any]] = []
        for si, seg, pts in d_segs:
            endpoints.append((f"dayr[{d}].s[{si}].start", pts[0], seg.get("ts")))
            endpoints.append((f"dayr[{d}].s[{si}].end", pts[-1], seg.get("te")))
        for li, lf, pts in d_lifts:
            endpoints.append((f"lift[{li}].start", pts[0], lf.get("ts")))
            endpoints.append((f"lift[{li}].end", pts[-1], lf.get("te")))

        for xi, x in enumerate(d_xfers):
            if not v.check(bool(endpoints), f"D: xfer[{d}][{xi}] ({x.get('n')}) on day with no route/lift endpoints"):
                continue
            dists = [(hv(x["ll"], pt), lbl, flg) for lbl, pt, flg in endpoints]
            min_dist, best_lbl, _ = min(dists, key=lambda t: t[0])
            v.check(
                min_dist <= 60.0,
                f"D: xfer[{d}][{xi}] ({x.get('n')}) is {min_dist:.1f} m from nearest endpoint {best_lbl} (limit <= 60 m)",
            )
            for dist_ep, lbl, flg in dists:
                if dist_ep <= 60.0:
                    v.check(
                        flg == 1,
                        f"D: xfer[{d}][{xi}] ({x.get('n')}) touches {lbl} ({dist_ep:.1f} m) but trim flag is {flg!r} (expected 1)",
                    )

    # 2b. routes[i].xf Endpoint Snap <= 60 m
    for ri, r_obj in enumerate(routes_arr):
        r_eps: list[tuple[str, list[float], Any]] = []
        for si, seg in enumerate(r_obj.get("s", [])):
            pts = decoded_polys.get(seg.get("ref", ""))
            if not pts:
                continue
            r_eps.append((f"routes[{ri}].s[{si}].start", pts[0], seg.get("ts")))
            r_eps.append((f"routes[{ri}].s[{si}].end", pts[-1], seg.get("te")))
        for xi, xf_ll in enumerate(r_obj.get("xf", [])):
            if not v.check(bool(r_eps), f"D: routes[{ri}].xf[{xi}] has no route endpoints"):
                continue
            dists = [(hv(xf_ll, pt), lbl, flg) for lbl, pt, flg in r_eps]
            min_dist, best_lbl, _ = min(dists, key=lambda t: t[0])
            v.check(
                min_dist <= 60.0,
                f"D: routes[{ri}].xf[{xi}] is {min_dist:.1f} m from nearest endpoint {best_lbl} (limit <= 60 m)",
            )
            for dist_ep, lbl, flg in dists:
                if dist_ep <= 60.0:
                    v.check(
                        flg == 1,
                        f"D: routes[{ri}].xf[{xi}] touches {lbl} ({dist_ep:.1f} m) but trim flag is {flg!r} (expected 1)",
                    )

    # --- D5. ROUTES <-> DAYR <-> B.leg Sync ---
    for bi, b in enumerate(bases):
        d0 = b["days"][0]["d"]
        r_segs = routes_arr[bi].get("s", [])
        d_obj = dayr.get(d0, {})
        d_segs = d_obj.get("s", [])
        if v.check(
            len(r_segs) == len(d_segs),
            f"D: routes[{bi}] segment count ({len(r_segs)}) != dayr[{d0}] ({len(d_segs)})",
        ):
            for si, (rs, ds) in enumerate(zip(r_segs, d_segs)):
                v.check(
                    rs.get("ref") == ds.get("ref"),
                    f"D: routes[{bi}].s[{si}].ref ({rs.get('ref')}) != dayr[{d0}].s[{si}].ref ({ds.get('ref')})",
                )
                v.check(
                    bool(rs.get("ts")) == bool(ds.get("ts")) and bool(rs.get("te")) == bool(ds.get("te")),
                    f"D: routes[{bi}].s[{si}] ts/te ({rs.get('ts')}/{rs.get('te')}) != dayr[{d0}].s[{si}] ({ds.get('ts')}/{ds.get('te')})",
                )
        leg = b.get("leg", {})
        leg_km = parse_leg_km(leg.get("k"))
        leg_min = parse_leg_min(leg.get("t"))
        day_km = d_obj.get("km")
        day_min = d_obj.get("min")
        if leg_km is not None and isinstance(day_km, (int, float)):
            tol_km = max(2.0, 0.05 * day_km)
            v.check(
                abs(leg_km - day_km) <= tol_km,
                f"D: B[{bi}].leg.k ({leg_km} km) disagrees with dayr[{d0}].km ({day_km} km, tol {tol_km:.1f})",
            )
        if leg_min is not None and isinstance(day_min, (int, float)):
            tol_min = max(5.0, 0.05 * day_min)
            v.check(
                abs(leg_min - day_min) <= tol_min,
                f"D: B[{bi}].leg.t ({leg_min} min) disagrees with dayr[{d0}].min ({day_min} min, tol {tol_min:.1f})",
            )

    # Also verify L_END agrees with dayr['8.02']
    if "8.02" in dayr:
        end_km = parse_leg_km(l_end_leg.get("k"))
        end_min = parse_leg_min(l_end_leg.get("t"))
        if end_km is not None:
            v.check(
                abs(end_km - dayr["8.02"]["km"]) <= 2.0,
                f"D: L_END.leg.k ({end_km}) disagrees with dayr['8.02'].km ({dayr['8.02']['km']})",
            )
        if end_min is not None:
            v.check(
                abs(end_min - dayr["8.02"]["min"]) <= 5.0,
                f"D: L_END.leg.t ({end_min}) disagrees with dayr['8.02'].min ({dayr['8.02']['min']})",
            )

    # --- D6. ELEV Sync ---
    for ek, ev in elev.items():
        v.check(
            isinstance(ev.get("h"), list) and len(ev["h"]) >= 2,
            f"D: elev[{ek!r}] missing/short height profile h",
        )
        ref_day: str | None = None
        if ek in dayr:
            ref_day = ek
        else:
            lm = re.fullmatch(r"L([1-8])", ek)
            if lm:
                ref_day = bases[int(lm.group(1))]["days"][0]["d"]
        if ref_day is not None:
            dk = dayr[ref_day].get("km")
            ek_km = ev.get("km")
            v.check(
                isinstance(ek_km, (int, float)),
                f"D: elev[{ek!r}] missing numeric km field (expected ~{dk})",
            )
            if isinstance(ek_km, (int, float)) and isinstance(dk, (int, float)) and dk > 0:
                tol = max(2.0, 0.05 * dk)
                v.check(
                    abs(ek_km - dk) <= tol,
                    f"D: elev[{ek!r}].km ({ek_km}) disagrees with dayr[{ref_day}].km ({dk}, tol {tol:.1f})",
                )

    # --- D7. 23.01 Explicit Regression Guard ---
    xf23 = xfer.get("23.01", [])
    v.check(len(xf23) >= 5, f"D[23.01]: Expected >= 5 XFER hubs on 23.01, got {len(xf23)}")
    expected_23_hubs = [
        ("Grindelwald Terminal", ("grindelwald terminal",), (46.625, 8.018)),
        ("Männlichen", ("männlichen", "mannlichen"), (46.6131, 7.9409)),
        ("Wengen", ("венген", "wengen"), (46.6056, 7.9224)),
        ("Lauterbrunnen", ("лаутербруннен", "lauterbrunnen"), (46.597, 7.908)),
        ("Zweilütschinen", ("zweilütschinen", "zweilutschinen"), (46.633, 7.900)),
    ]
    for label, keywords, approx_ll in expected_23_hubs:
        found = any(
            any(kw in str(x.get("n", "")).lower() for kw in keywords)
            or hv(x["ll"], approx_ll) < 350.0
            for x in xf23
        )
        v.check(found, f"D[23.01]: Missing required XFER hub {label!r} in xfer['23.01']")

    if len(lifts) >= 3:
        lf1, lf2 = lifts[1], lifts[2]
        v.check(
            lf1.get("d") == "23.01" and lf1.get("ts") == 1 and lf1.get("te") == 1,
            f"D[23.01]: LIFT[1] ({lf1.get('n')}) must have d='23.01', ts=1, te=1 (got d={lf1.get('d')}, ts={lf1.get('ts')}, te={lf1.get('te')})",
        )
        v.check(
            lf2.get("d") == "23.01"
            and lf2.get("ts") == 1
            and lf2.get("te") == 1
            and isinstance(lf2.get("dn"), (int, float))
            and lf2["dn"] > 0,
            f"D[23.01]: LIFT[2] ({lf2.get('n')}) must have d='23.01', ts=1, te=1, dn>0 "
            f"(got d={lf2.get('d')}, ts={lf2.get('ts')}, te={lf2.get('te')}, dn={lf2.get('dn')})",
        )

    s23 = dayr.get("23.01", {}).get("s", [])
    v.check(
        len(s23) >= 1 and s23[0].get("ts") == 1,
        f"D[23.01]: DAYR['23.01'].s[0] (WAB train) must have ts=1, got {s23[0].get('ts') if s23 else None!r}",
    )

    dp23_stops = dayplan.get("23.01", {}).get("s", [])
    v.check(
        "~Лаутербруннен и Штауббах" in dp23_stops and "Лаутербруннен и Штауббах" not in dp23_stops,
        "D[23.01]: DAYPLAN['23.01'].s must prefix 'Лаутербруннен и Штауббах' with '~'",
    )

    # Regression guard for 22.01 Lörrach 175 -> 174 km consistency
    for x in xfer.get("22.01", []):
        v.check(
            "175 км" not in str(x.get("d", "")),
            f"D[22.01]: xfer['22.01'] ({x.get('n')}) still contains stale '175 км': {x.get('d')!r}",
        )


def main() -> int:
    v = Validator()
    validate_section_a(v)
    validate_section_b(v)
    validate_sections_c_and_d(v)

    for w in v.warnings:
        print(f"WARN: {w}")
    if v.errors:
        print(f"\nFAIL: {len(v.errors)} error(s), {v.passed} check(s) passed:\n", file=sys.stderr)
        for err in v.errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print(f"OK: All {v.passed} validation checks passed ({len(v.warnings)} warnings).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
