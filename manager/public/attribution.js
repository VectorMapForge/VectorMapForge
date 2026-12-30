// Shows the credits of a VectorMapForge map where the dashboard (Attribution) says. For a page
// with MapLibre GL JS:
//   <script src="https://tiles.example.com/attribution.js"></script>
//   const map = new maplibregl.Map({ ..., attributionControl: false });
//   vmfAttribution(map);
// An app that draws the credits itself reads the same from the style (README, "Attribution"):
//   style.metadata['vectormapforge:attribution']
(() => {
  // Texts go in as text and links only as https, whatever the style says.
  function place(container, { position, marginX, marginY, credits }) {
    container.querySelector(':scope > .vmf-attribution')?.remove();
    const [side, across] = position.split('-');
    const box = document.createElement('div');
    box.className = 'vmf-attribution';
    box.style.cssText = 'position:absolute;z-index:2;box-sizing:border-box;width:max-content;padding:2px 6px;' +
      'background:rgba(255,255,255,.75);color:#333;font:11px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;text-align:center';
    const edge = (name, margin) => `calc(${Number(margin) || 0}px + env(safe-area-inset-${name}, 0px))`;
    box.style[side] = edge(side, marginY);
    if (across === 'center') Object.assign(box.style, { left: '50%', transform: 'translateX(-50%)', maxWidth: '100%' });
    else Object.assign(box.style, { [across]: edge(across, marginX), maxWidth: `calc(100% - ${Number(marginX) || 0}px)` });
    credits.forEach(({ text, url }, i) => {
      if (i) box.append(' ');
      const a = document.createElement('a');
      a.textContent = text;
      if (/^https:\/\//.test(url)) Object.assign(a, { href: url, target: '_blank', rel: 'noopener' });
      a.style.cssText = 'color:inherit;text-decoration:none';
      box.append(a);
    });
    container.append(box);
  }
  window.vmfAttribution = map => {
    const show = () => {
      let data;
      try { data = map.getStyle()?.metadata?.['vectormapforge:attribution']; } catch {} // not loaded yet
      if (data) place(map.getContainer(), data);
    };
    map.on('style.load', show);
    show();
  };
  window.vmfAttribution.place = place;
})();
