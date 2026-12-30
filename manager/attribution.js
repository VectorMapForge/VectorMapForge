// The credits a map has to show, and the named presets that say where: attribution.json.
// A preset only places the credits; the licences ask for them, so none can take them away.
// See README "Attribution". Tests: attribution.test.js.
const crypto = require('crypto');
const fs = require('fs');
const { KeyError: Refusal, cleanName, sameName } = require('./access-keys');

const CREDITS = [
  { text: '© OpenMapTiles', url: 'https://openmaptiles.org/' },
  { text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' },
];
// For TileJSON, where MapLibre and others read it.
const CREDITS_HTML = CREDITS.map(c => `<a href="${c.url}" target="_blank" rel="noopener">${c.text}</a>`).join(' ');

const POSITIONS = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'];
const MARGIN_MAX = 200;  // pixels: the credits must stay on the screen of a phone
const PRESETS_MAX = 50;
// Always there and never changed, so there is something to fall back on.
const DEFAULT = Object.freeze({ id: 'default', name: 'Default', position: 'bottom-right', marginX: 0, marginY: 0 });

function cleanMargin(value, name) {
  if (!Number.isInteger(value) || value < 0 || value > MARGIN_MAX) throw new Refusal(`${name} must be a whole number from 0 to ${MARGIN_MAX}`);
  return value;
}
function cleanPosition(value) {
  if (!POSITIONS.includes(value)) throw new Refusal(`position must be one of: ${POSITIONS.join(', ')}`);
  return value;
}

class Attribution {
  constructor(file) {
    this.file = file;
    this.everyone = DEFAULT.id;
    this.own = [];
    let saved;
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
      if (e.code === 'ENOENT') return;
    }
    try {
      this.own = saved.presets.map(p => ({ id: String(p.id), ...this.clean(p) }));
      this.everyone = saved.everyone;
    } catch {
      // The credits are shown all the same, in the default place.
      this.own = [];
      const aside = `${file}.unreadable-${Date.now()}`;
      try { fs.renameSync(file, aside); } catch {}
      console.error(`[attribution] ${file} could not be read; moved to ${aside}. The default place is used.`);
    }
  }

  clean({ name, position, marginX, marginY } = {}) {
    return {
      name: cleanName(name),
      position: cleanPosition(position),
      marginX: cleanMargin(marginX, 'marginX'),
      marginY: cleanMargin(marginY, 'marginY'),
    };
  }

  // Saves the new state first, so that memory and file never differ.
  save({ everyone = this.everyone, own = this.own }) {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ everyone, presets: own }, null, 2));
    fs.renameSync(tmp, this.file);
    Object.assign(this, { everyone, own });
  }

  get presets() { return [DEFAULT, ...this.own]; }
  find(id) { return this.presets.find(p => p.id === id); }
  get(id) {
    const preset = this.find(id);
    if (!preset) throw new Refusal('No such preset', 404);
    return preset;
  }
  getOwn(id) {
    if (this.get(id) === DEFAULT) throw new Refusal('The default preset cannot be changed or deleted: add one of your own');
    return this.get(id);
  }
  requireFree(name, except) {
    if (this.presets.some(p => p !== except && sameName(p.name, name))) throw new Refusal(`There is already a preset named "${name}"`, 409);
  }

  setEveryone(id) { this.save({ everyone: this.get(id).id }); }

  create(values) {
    if (this.own.length >= PRESETS_MAX) throw new Refusal(`There can be at most ${PRESETS_MAX} presets`);
    const preset = { id: crypto.randomUUID(), ...this.clean(values) };
    this.requireFree(preset.name);
    this.save({ own: [...this.own, preset] });
    return preset;
  }

  update(id, values) {
    const old = this.getOwn(id);
    const preset = { id, ...this.clean({ ...old, ...values }) };
    this.requireFree(preset.name, old);
    this.save({ own: this.own.map(p => p === old ? preset : p) });
    return preset;
  }

  // `keys`: the names of the access keys that use it.
  remove(id, keys = []) {
    const preset = this.getOwn(id);
    if (this.everyone === id) throw new Refusal(`"${preset.name}" is used for everyone: choose another one there first`, 409);
    if (keys.length) throw new Refusal(`"${preset.name}" is used by the keys: ${keys.join(', ')}. Choose another one for them first`, 409);
    this.save({ own: this.own.filter(p => p !== preset) });
  }

  // What a map is told: the preset of its key, else everyone's.
  forKey(entry) {
    const { position, marginX, marginY } = this.find(entry?.attribution) || this.find(this.everyone) || DEFAULT;
    return { position, marginX, marginY, credits: CREDITS };
  }
}

// The credits of a tile file: ours, and those of a maker we do not know about.
function creditsOf(attribution) {
  return !attribution || /openstreetmap/i.test(attribution) ? CREDITS_HTML : `${CREDITS_HTML} ${attribution}`;
}

module.exports = { Attribution, CREDITS, CREDITS_HTML, creditsOf, POSITIONS, MARGIN_MAX, PRESETS_MAX, DEFAULT };
