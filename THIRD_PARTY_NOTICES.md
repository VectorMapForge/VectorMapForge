# Third Party Notices

This software uses the following open source components:

## Tilemaker

- **Repository**: https://github.com/systemed/tilemaker
- **Version**: v3.2.0, built from the mirror https://github.com/VectorMapForge/tilemaker (`TILEMAKER_REPO` may name another fork)
- **License**: WTFPL (Do What The F*** You Want To Public License)

Tilemaker is used for generating vector tiles (MBTiles) from OpenStreetMap PBF data.

## tileserver-rs

- **Repository**: https://github.com/vinayakkulkarni/tileserver-rs
- **Version**: 2.41.5, the upstream image copied to `ghcr.io/vectormapforge/tileserver-rs` (source mirror: https://github.com/VectorMapForge/tileserver-rs)
- **License**: MIT License

```
MIT License

Copyright (c) 2023-current Vinayak Kulkarni <inbox.vinayak@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

tileserver-rs is used for serving vector tiles (MBTiles) over HTTP.

## Other Components

### OpenMapTiles Schema

- **Repository**: https://github.com/openmaptiles/openmaptiles
- **License**: BSD-3-Clause

Tilemaker uses the OpenMapTiles schema configuration and Lua processing scripts.

### Natural Earth

- **Website**: https://www.naturalearthdata.com/ (data from https://github.com/nvkelso/natural-earth-vector, `v5.1.2`)
- **License**: Public domain (no attribution required)

The world basemap (oceans, country borders and names, `manager/public/basemap/`) is made from
the 1:50m data by `scripts/build-basemap.py`.

### OpenStreetMap data

- **Website**: https://www.openstreetmap.org/copyright
- **License**: Open Database License (ODbL) 1.0, attribution "© OpenStreetMap contributors"

The regions are OSM extracts from Geofabrik, BBBike or OpenStreetMap France, and the sea in them
is made from the water polygons of https://osmdata.openstreetmap.de/ (OSM data, same licence).
None of them is part of this repository: they are downloaded when a region is built.

### Shortbread Schema (Optional)

- **Repository**: https://github.com/versatiles-org/shortbread-tilemaker
- **License**: MIT License

Alternative schema supported by Tilemaker.

---

For full license texts, please visit the respective project repositories.
