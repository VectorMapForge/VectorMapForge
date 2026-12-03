#!/usr/bin/env python3
"""Builds the world basemap the viewer draws under the built regions: oceans, country borders
and country names, from Natural Earth 1:50m (public domain, no attribution required).

The output is kept in the repository (manager/public/basemap/), so nothing is fetched at run
time. Run this only to change the data or the Natural Earth version:

    python3 scripts/build-basemap.py

Coordinates are rounded to 3 decimals (about 100 m, finer than the 1:50m data) and only the
properties the style uses are kept, to keep the files small. See docs/dependencies.md.
"""
import json
import os
import urllib.request

NE_VERSION = "v5.1.2"
# Only needed to rebuild: the output files in the repository are the kept copy.
NE_BASES = [
    f"https://raw.githubusercontent.com/nvkelso/natural-earth-vector/{NE_VERSION}/geojson",
]
OUT = os.path.join(os.path.dirname(__file__), "..", "manager", "public", "basemap")


def fetch(name):
    for base in NE_BASES:
        url = f"{base}/{name}.geojson"
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                print(f"fetched {url}")
                return json.load(r)
        except Exception as e:  # noqa: BLE001 - try the next source
            print(f"not available: {url} ({e})")
    raise SystemExit(f"{name}: no source had it")


def rounded(coords):
    if isinstance(coords[0], (int, float)):
        return [round(coords[0], 3), round(coords[1], 3)]
    return [rounded(c) for c in coords]


def write(name, features):
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, name)
    with open(path, "w") as f:
        json.dump({"type": "FeatureCollection", "features": features}, f, separators=(",", ":"))
    print(f"wrote {os.path.relpath(path)} ({os.path.getsize(path) / 1e6:.2f} MB, {len(features)} features)")


ocean = fetch("ne_50m_ocean")
write("ocean.geojson", [
    {"type": "Feature", "properties": {},
     "geometry": {"type": f["geometry"]["type"], "coordinates": rounded(f["geometry"]["coordinates"])}}
    for f in ocean["features"]
])

borders = fetch("ne_50m_admin_0_boundary_lines_land")
write("borders.geojson", [
    {"type": "Feature", "properties": {},
     "geometry": {"type": f["geometry"]["type"], "coordinates": rounded(f["geometry"]["coordinates"])}}
    for f in borders["features"]
])

# One point per country where Natural Earth suggests its label, with the zoom it starts at.
countries = fetch("ne_50m_admin_0_countries")
write("country-labels.geojson", [
    {"type": "Feature",
     "properties": {"name": p["NAME"], "min_zoom": p.get("MIN_LABEL", 2), "rank": p.get("LABELRANK", 5)},
     "geometry": {"type": "Point", "coordinates": [round(p["LABEL_X"], 3), round(p["LABEL_Y"], 3)]}}
    for p in (f["properties"] for f in countries["features"])
    if p.get("LABEL_X") is not None
])
