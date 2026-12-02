// Import z pliku eksportu innej strony startowej z kafelkami (JSON z „db.dials” i „db.groups”) → grupy Mojej Karty.
// Logo z galerii (thumb_url) trafiają do imageSrc – Moja Karta pobierze je sama po imporcie.
import { uid, makeTile, hostOf } from './storage.js';

// Taki eksport potrafi zapisać polskie znaki jako „krzaki” (UTF-8 odczytane jako Windows-1250) – naprawa
const CP1250 = (() => {
  const dec = new TextDecoder('windows-1250');
  const map = new Map();
  for (let b = 0; b < 256; b++) map.set(dec.decode(new Uint8Array([b])), b);
  return map;
})();
function fixMojibake(s) {
  if (!s || !/[ÄĹĂâ€]/.test(s)) return s;
  const bytes = [];
  for (const ch of s) {
    const b = CP1250.get(ch);
    if (b === undefined) return s;
    bytes.push(b);
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes)); } catch { return s; }
}

// krótka nazwa kafelka z długiego tytułu strony
function shortTitle(title, url) {
  const t = fixMojibake(title || '').trim();
  const h = hostOf(url);
  const parts0 = h.split('.');
  const base = parts0.length > 1 ? parts0[parts0.length - 2] : h;
  const cap = base.charAt(0).toUpperCase() + base.slice(1);
  if (!t || /Error getting title/i.test(t)) return cap;
  if (t.length <= 26) return t;
  const parts = t.split(/\s+(?:-|–|\||::|»|:)\s+|::/).map(p => p.trim()).filter(Boolean);
  const withName = parts.find(p => p.toLowerCase().replace(/\s/g, '').includes(base.toLowerCase()) && p.length <= 30);
  if (withName) return withName;
  if (parts[0] && parts[0].length <= 30) return parts[0];
  return cap;
}

export function isDialExport(json) {
  const db = json?.db || json;
  return Array.isArray(db?.dials) && Array.isArray(db?.groups);
}

// zwraca { groups, tiles } – grupy w formacie Mojej Karty
export function dialToGroups(json) {
  const db = json.db || json;
  const groups = [...db.groups].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const out = [];
  let count = 0;
  for (const g of groups) {
    const dials = db.dials.filter(d => d.group_id === g.id).sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    const tiles = [];
    const seen = new Map();
    for (const d of dials) {
      let url = d.url;
      if (!url) continue;
      // link przekierowujący → prawdziwy adres strony
      if (d.display_url && hostOf(d.display_url) !== hostOf(url)) url = d.display_url;
      let path = '';
      try { path = new URL(url).pathname.replace(/\/$/, ''); } catch {}
      const key = hostOf(url) + path;
      const img = (d.thumb || '').startsWith('data:image') ? d.thumb : null;
      const src = !img && d.thumb_source_type === 'url' && d.thumb_url ? d.thumb_url : null;
      const prev = seen.get(key);
      if (prev) {
        if (img && !prev.image) { prev.image = img; prev.imageFit = 'contain'; delete prev.imageSrc; }
        continue;
      }
      const t = makeTile(url, shortTitle(d.title || d.auto_title, url));
      if (img) { t.image = img; t.imageFit = 'contain'; }
      if (src) { t.imageSrc = src; t.imageFit = 'contain'; }
      seen.set(key, t);
      tiles.push(t);
    }
    if (!tiles.length) continue;
    count += tiles.length;
    out.push({ id: uid(), name: fixMojibake(g.name || '') || 'Import', locked: false, tiles });
  }
  return { groups: out, tiles: count };
}
