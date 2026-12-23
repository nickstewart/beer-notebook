/* Beer Notebook – scoring rules, formatting and backup reading.
   Nothing here touches the page or Firebase. */

export const SCORE_FIELDS = ['taste', 'aroma', 'body', 'aftertaste'];
export const SCORE_LABELS = { taste: 'Taste', aroma: 'Aroma', body: 'Body', aftertaste: 'Aftertaste' };
export const USER_FIELDS = SCORE_FIELDS.concat(['buyAgain', 'price', 'abv', 'notes']);
export const BUY_OPTIONS = [['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']];
export const MAX_NOTES = 2000;
export const MAX_TEXT = 80;
export const UNKNOWN_BREWERY = 'Unknown brewery';

/* ---------- One person's scores for one beer ---------- */

/* Whatever is stored, return a complete and safe record. */
export function cleanRecord(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  SCORE_FIELDS.forEach((f) => {
    const v = r[f];
    out[f] = typeof v === 'number' && v >= 1 && v <= 10 ? Math.round(v) : null;
  });
  out.buyAgain = ['yes', 'maybe', 'no'].includes(r.buyAgain) ? r.buyAgain : '';
  out.price = cleanNumber(r.price, 1000);
  out.abv = cleanNumber(r.abv, 100);
  out.notes = typeof r.notes === 'string' ? r.notes.slice(0, MAX_NOTES) : '';
  return out;
}

function cleanNumber(v, max) {
  const n = typeof v === 'string' ? parseNumber(v) : v;
  return typeof n === 'number' && isFinite(n) && n >= 0 && n <= max ? n : null;
}

export function hasData(rec) {
  return USER_FIELDS.some((f) => rec[f] !== null && rec[f] !== '');
}

/* ---------- Averages ---------- */

export function mean(values) {
  const v = values.filter((x) => typeof x === 'number' && !isNaN(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

/* A person's score for a beer: the mean of the categories they filled in. */
export function average(rec) {
  return mean(SCORE_FIELDS.map((f) => rec[f]));
}

/* Highest first; unscored last. */
export function compareAverages(a, b) {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  // Rounded so that tiny floating-point differences count as a tie.
  return Math.round((b - a) * 1e6) / 1e6;
}

/* ---------- Text and numbers ---------- */

export function fmtAvg(avg) { return avg === null ? '–' : avg.toFixed(1); }
export function fmtPrice(p) { return typeof p === 'number' && !isNaN(p) ? p.toFixed(2) : ''; }
export function fmtNumber(n) { return typeof n === 'number' && !isNaN(n) ? String(n) : ''; }

/* null = blank, undefined = not a number. */
export function parseNumber(text) {
  const t = String(text).trim().replace(',', '.').replace(/[£%\s]/g, '');
  if (t === '') return null;
  return /^\d*\.?\d*$/.test(t) && t !== '.' ? parseFloat(t) : undefined;
}

export function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function normalise(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
}

export function slug(s) {
  return normalise(s).replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); }

/* ---------- The beer list ---------- */

export function findBeer(beers, brewery, name) {
  const b = normalise(brewery), n = normalise(name);
  return beers.find((x) => normalise(x.brewery) === b && normalise(x.beer) === n) || null;
}

export function newBeerId(brewery, name, taken) {
  const base = (slug(brewery) || 'brewery') + '--' + (slug(name) || 'beer');
  let id = base, i = 2;
  while (taken.has(id)) id = base + '-' + i++;
  return id;
}

/* ---------- Reading a backup from the old app (or this one) ---------- */

/* Works out what importing would do, without doing it.
   Beers with nothing filled in are skipped, so they cannot blank out scores
   already in this app. */
export function readBackup(text, beers) {
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error('That is not a valid backup.'); }
  const list = Array.isArray(data) ? data : data && data.beers;
  if (!Array.isArray(list)) throw new Error('No beers found in that backup.');

  const known = beers.slice();
  const taken = new Set(beers.map((b) => b.id));
  const scores = {};
  const newBeers = [];
  let found = 0;

  list.forEach((b) => {
    if (!b || typeof b !== 'object') return;
    const brewery = String(b.brewery || '').trim().slice(0, MAX_TEXT) || UNKNOWN_BREWERY;
    const name = String(b.beer || '').trim().slice(0, MAX_TEXT);
    let match = known.find((x) => x.id === b.id) || (name && findBeer(known, brewery, name));
    if (!match && !name) return;
    found++;
    const rec = cleanRecord(b);
    if (!match) {
      match = {
        id: newBeerId(brewery, name, taken),
        brewery, beer: name,
        style: String(b.style || '').trim().slice(0, MAX_TEXT)
      };
      taken.add(match.id);
      known.push(match);
      newBeers.push(match);
    }
    if (hasData(rec)) scores[match.id] = rec;
  });
  if (!found) throw new Error('No beers found in that backup.');

  const order = Array.isArray(data.breweryOrder)
    ? data.breweryOrder.filter((n) => typeof n === 'string' && n) : [];
  return { scores, newBeers, breweryOrder: order };
}
