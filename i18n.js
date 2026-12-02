// Języki Mojej Karty: polski (teksty w kodzie) i angielski (słownik i18n-en.js).
//
// t('Tekst {0}', x)  – tłumaczy tekst; {0}, {1}… zastępuje kolejnymi argumentami
// plural(n, '1', '2-4', '5+') – polska odmiana; po angielsku: n === 1 ? pierwsza forma : ostatnia
// Język: ustawienie „lang” (auto | pl | en), zapamiętane też w localStorage, żeby strona
// mogła przetłumaczyć się od razu, zanim wczyta dane.
import EN from './i18n-en.js';

export const LANGS = ['pl', 'en'];
let LANG = 'pl';

// polski, gdy po polsku jest interfejs przeglądarki albo pierwszy z preferowanych języków stron
export function detectLang() {
  const nav = globalThis.navigator;
  const cands = [globalThis.chrome?.i18n?.getUILanguage?.(), nav?.languages?.[0], nav?.language];
  return cands.some(l => (l || '').toLowerCase().startsWith('pl')) ? 'pl' : 'en';
}

// pref: 'auto' | 'pl' | 'en'
export function setLang(pref) {
  LANG = LANGS.includes(pref) ? pref : detectLang();
  if (globalThis.document?.documentElement) document.documentElement.lang = LANG;
  return LANG;
}

export const lang = () => LANG;
export const LOCALE = () => (LANG === 'pl' ? 'pl-PL' : (globalThis.navigator?.language?.startsWith('en') ? navigator.language : 'en-GB'));

// zapamiętany wybór (tylko na stronach – w service workerze nie ma localStorage)
export function storedPref() {
  try { return globalThis.localStorage?.getItem('lang') || 'auto'; } catch { return 'auto'; }
}
export function storePref(pref) {
  try { globalThis.localStorage?.setItem('lang', pref || 'auto'); } catch {}
}

function fill(s, args) {
  return args.length ? s.replace(/\{(\d+)\}/g, (m, i) => (args[i] ?? m)) : s;
}

export function t(s, ...args) {
  if (LANG === 'pl' || s == null) return fill(String(s ?? ''), args);
  const e = EN[s];
  return fill(Array.isArray(e) ? e[1] : (e ?? s), args);
}

export function plural(n, one, few, many) {
  if (LANG !== 'pl') {
    const e = EN[many] ?? EN[one];
    if (Array.isArray(e)) return n === 1 ? e[0] : e[1];
    return n === 1 ? t(one) : t(many);
  }
  if (n === 1) return one;
  const d = n % 10, h = n % 100;
  return d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
}

// tłumaczy statyczny HTML: teksty i atrybuty (title, placeholder…); pomija elementy z translate="no"
const ATTRS = ['title', 'placeholder', 'aria-label', 'data-title', 'label', 'alt'];
export function translateDom(root = document.body) {
  if (LANG === 'pl' || !root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: n => (n.parentElement?.closest('script, style, [translate="no"]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const raw = n.nodeValue;
    const key = raw.replace(/\s+/g, ' ').trim();
    if (!key || !(key in EN)) continue;
    const lead = raw.match(/^\s*/)[0] ? ' ' : '', trail = raw.match(/\s*$/)[0] ? ' ' : '';
    n.nodeValue = lead + t(key) + trail;
  }
  for (const el of root.querySelectorAll('[' + ATTRS.join('],[') + ']')) {
    if (el.closest('[translate="no"]')) continue;
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v && v.trim() in EN) el.setAttribute(a, t(v.trim()));
    }
  }
  if (root === document.body && document.title in EN) document.title = t(document.title);
}

// język od razu przy wczytaniu modułu (strona: zapamiętany wybór; tło: wykrycie, potem setLang z ustawień)
setLang(storedPref());
