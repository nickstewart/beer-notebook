/* Beer Notebook – sign-in, shared data and offline sync (Firebase).
 *
 * Firestore keeps a copy of everything on the phone, so reading and scoring
 * work offline; it sends changes by itself when the phone is back online.
 *
 * Each person's scores are ONE document (scores/{uid}). Opening the app then
 * costs about one read per friend, which stays well inside the free plan.
 */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, connectAuthEmulator, onAuthStateChanged, signOut,
  GoogleAuthProvider, signInWithPopup,
  sendSignInLinkToEmail, isSignInWithEmailLink, signInWithEmailLink
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  initializeFirestore, connectFirestoreEmulator, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, onSnapshot, setDoc, updateDoc, deleteDoc, writeBatch,
  waitForPendingWrites, terminate, clearIndexedDbPersistence
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firebaseConfig, useEmulators } from './config.js';
import { USER_FIELDS, cleanRecord, hasData, average, mean, newBeerId, readBackup, UNKNOWN_BREWERY } from './logic.js';

const SEED_KEY = 'beerNotebook.seed.v1';       // last good copy of beers.json
const PENDING_KEY = 'beerNotebook.pending.v1.'; // + uid: edits not yet handed to Firestore
const EMAIL_KEY = 'beerNotebook.signInEmail';
const SAVE_DELAY_MS = 1500;                    // groups quick taps into one save

/* What the screens read.
   status: loading | signedOut | checking | needsConnection | notInvited | ready */
export const state = {
  status: 'loading',
  user: null,          // { uid, email }
  member: null,        // { name, admin }
  members: null,       // the invite list (admin only)
  people: {},          // uid -> { name, beers }
  sharedBeers: [],     // beers added in the app
  seed: [],            // beers.json
  loaded: false,       // scores have arrived at least once
  unsynced: false      // changes waiting to be sent
};

let auth, db;
let onChange = () => {};
let onError = () => {};
let stops = [];
let stopMember = null;

/* ---------------- Start-up ---------------- */

export function start(handlers) {
  onChange = handlers.change;
  onError = handlers.error;
  const app = initializeApp(useEmulators
    ? { apiKey: 'demo', projectId: 'demo-beer-notebook', authDomain: 'localhost' }
    : firebaseConfig);
  auth = getAuth(app);
  auth.languageCode = 'en';
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
  });
  if (useEmulators) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }
  onAuthStateChanged(auth, userChanged);
}

function setStatus(status) {
  state.status = status;
  onChange('status');
}

function userChanged(user) {
  stopListening();
  if (stopMember) { stopMember(); stopMember = null; }
  state.user = user ? { uid: user.uid, email: (user.email || '').toLowerCase() } : null;
  state.member = null;
  if (!user) { setStatus('signedOut'); return; }
  pending = loadPending();
  setStatus('checking');
  watchInvite();
}

/* Follow this person's own invite: it lets them in, and shuts the app if an
   admin removes them. */
function watchInvite() {
  const ref = doc(db, 'members', state.user.email);
  stopMember = onSnapshot(ref, { includeMetadataChanges: true }, (snap) => {
    if (!snap.exists()) {
      // "Not found" only counts when the server says so.
      if (snap.metadata.fromCache) {
        if (state.status !== 'ready') setStatus('needsConnection');
      } else {
        lockOut();
      }
      return;
    }
    const data = snap.data();
    const first = state.status !== 'ready';
    state.member = { name: data.name || state.user.email.split('@')[0], admin: data.admin === true };
    if (first) {
      state.status = 'ready';
      listen();
      flush(true);
    }
    if (data.uid !== state.user.uid && !snap.metadata.fromCache) {
      updateDoc(ref, { uid: state.user.uid }).catch(() => { /* tried again next time */ });
    }
    onChange(first ? 'status' : 'data');
  }, lockOut);
}

function lockOut() {
  stopListening();
  setStatus('notInvited');
}

function stopListening() {
  stops.forEach((stop) => stop());
  stops = [];
  state.members = null;
  state.people = {};
  state.sharedBeers = [];
  state.loaded = false;
  state.unsynced = false;
}

function listen() {
  const failed = (err) => {
    // Being removed closes these too; the invite listener deals with that.
    if (err.code !== 'permission-denied') onError('Could not load the shared scores');
  };
  stops.push(onSnapshot(collection(db, 'scores'), { includeMetadataChanges: true }, (snap) => {
    const people = {};
    snap.forEach((d) => {
      const data = d.data();
      people[d.id] = {
        name: typeof data.name === 'string' && data.name ? data.name : 'Someone',
        beers: data.beers && typeof data.beers === 'object' ? data.beers : {}
      };
      if (d.id === state.user.uid) state.unsynced = d.metadata.hasPendingWrites;
    });
    state.people = people;
    state.loaded = state.loaded || !snap.metadata.fromCache || !snap.empty;
    settlePending();
    onChange('data');
  }, failed));
  stops.push(onSnapshot(collection(db, 'beers'), (snap) => {
    state.sharedBeers = snap.docs.map((d) => {
      const b = d.data();
      return { id: d.id, brewery: String(b.brewery || ''), beer: String(b.beer || ''), style: String(b.style || ''),
               addedBy: b.addedBy, addedAt: b.addedAt || 0, custom: true };
    }).sort((a, b) => a.addedAt - b.addedAt);
    onChange('data');
  }, failed));
  if (state.member.admin) {
    stops.push(onSnapshot(collection(db, 'members'), (snap) => {
      state.members = snap.docs
        .map((d) => ({ email: d.id, name: d.data().name || d.id, admin: d.data().admin === true, uid: d.data().uid || null }))
        .sort((a, b) => a.name.localeCompare(b.name, 'en-GB'));
      onChange('members');
    }, failed));
  }
}

/* ---------------- Signing in and out ---------------- */

export function signInWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return signInWithPopup(auth, provider);
}

export async function sendLink(email) {
  const address = email.trim().toLowerCase();
  await sendSignInLinkToEmail(auth, address, { url: location.origin + '/', handleCodeInApp: true });
  try { localStorage.setItem(EMAIL_KEY, address); } catch (e) { /* they will be asked for it */ }
}

export function isSignInLink(url) {
  try { return isSignInWithEmailLink(auth, url); } catch (e) { return false; }
}

export function rememberedEmail() {
  try { return localStorage.getItem(EMAIL_KEY) || ''; } catch (e) { return ''; }
}

export async function signInWithLink(email, url) {
  await signInWithEmailLink(auth, email.trim().toLowerCase(), url);
  try { localStorage.removeItem(EMAIL_KEY); } catch (e) { /* ignore */ }
}

/* true once everything has reached the server; false if that takes too long. */
export function syncNow(ms) {
  flush(true);
  return Promise.race([
    waitForPendingWrites(db).then(() => true, () => false),
    new Promise((resolve) => setTimeout(() => resolve(false), ms))
  ]);
}

/* Signs out and removes the shared data from this device. */
export async function leave() {
  const uid = state.user && state.user.uid;
  clearTimeout(saveTimer);
  pending = {};
  if (uid) localStorage.removeItem(PENDING_KEY + uid);
  if (stopMember) { stopMember(); stopMember = null; }
  stopListening();
  await signOut(auth);
  try {
    await terminate(db);
    await clearIndexedDbPersistence(db);
  } catch (e) { /* another tab is open; it still cannot be read without signing in */ }
}

/* ---------------- Beers ---------------- */

/* The starting list, then beers people have added. */
export function allBeers() {
  const ids = new Set(state.seed.map((b) => b.id));
  return state.seed.concat(state.sharedBeers.filter((b) => !ids.has(b.id)));
}

export function getBeer(id) {
  return allBeers().find((b) => b.id === id) || null;
}

function createBeer(beer) {
  return setDoc(doc(db, 'beers', beer.id), {
    brewery: beer.brewery, beer: beer.beer, style: beer.style,
    addedBy: state.user.uid, addedAt: Date.now()
  });
}

export function addBeer(brewery, name, style) {
  const id = newBeerId(brewery, name, new Set(allBeers().map((b) => b.id)));
  createBeer({ id, brewery, beer: name, style }).catch(() => {
    // Someone else added the same beer while we were offline: theirs is used,
    // and because the id is the same, our scores attach to it.
    if (!getBeer(id)) onError('That beer could not be added');
  });
  return id;
}

export function canDelete(beer) {
  if (!beer.custom) return false;
  if (state.member.admin) return true;
  return beer.addedBy === state.user.uid && !scoresFor(beer.id).some((s) => !s.mine);
}

export function deleteBeer(id) {
  deleteDoc(doc(db, 'beers', id)).catch(() => onError('That beer could not be deleted'));
}

export function loadSeed() {
  // The changing query string gets past GitHub's 10-minute server cache.
  return fetch('/beers.json?t=' + Date.now(), { cache: 'no-store' })
    .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then((list) => {
      if (!Array.isArray(list)) throw new Error('Bad beers.json');
      try { localStorage.setItem(SEED_KEY, JSON.stringify(list)); } catch (e) { /* ignore */ }
      return list;
    })
    .catch(() => {
      try { return JSON.parse(localStorage.getItem(SEED_KEY)) || []; } catch (e) { return []; }
    })
    .then((list) => {
      const seed = list.filter((b) => b && b.id).map((b) => ({
        id: b.id, brewery: b.brewery || UNKNOWN_BREWERY, beer: b.beer || '', style: b.style || '', custom: false
      }));
      if (JSON.stringify(seed) === JSON.stringify(state.seed)) return;
      state.seed = seed;
      onChange('data');
    });
}

/* ---------------- Scores ---------------- */

/* Edits go: pending (saved on the phone at once) → Firestore (after a short
   pause) → the server. An edit stays in "pending" until Firestore shows it
   back to us, so closing the app at any moment loses nothing. */
let pending = {};      // beerId -> { field: value }
let unsent = false;    // pending holds something not yet handed to Firestore
let saveTimer = null;

function loadPending() {
  try {
    const p = JSON.parse(localStorage.getItem(PENDING_KEY + state.user.uid));
    unsent = !!p && Object.keys(p).length > 0;
    return p && typeof p === 'object' ? p : {};
  } catch (e) { unsent = false; return {}; }
}

function storePending() {
  try { localStorage.setItem(PENDING_KEY + state.user.uid, JSON.stringify(pending)); }
  catch (e) { onError('Could not save – storage is full or blocked'); }
}

function myStoredBeers() {
  const me = state.people[state.user.uid];
  return me ? me.beers : {};
}

export function myScore(beerId) {
  return cleanRecord({ ...myStoredBeers()[beerId], ...pending[beerId] });
}

export function setField(beerId, field, value) {
  pending[beerId] = { ...pending[beerId], [field]: value };
  unsent = true;
  storePending();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, SAVE_DELAY_MS);
}

/* Hand pending edits to Firestore. */
export function flush(force) {
  clearTimeout(saveTimer);
  if (state.status !== 'ready' || !(unsent || force) || !Object.keys(pending).length) return;
  unsent = false;
  const beers = {};
  Object.keys(pending).forEach((id) => { beers[id] = { ...pending[id], updated: Date.now() }; });
  writeMine({ beers });
}

function writeMine(data) {
  return setDoc(doc(db, 'scores', state.user.uid),
    { name: myName(), updatedAt: Date.now(), ...data }, { merge: true })
    .catch(() => onError('Your last change was refused by the server'));
}

/* Drop pending edits that Firestore now holds. */
function settlePending() {
  const stored = myStoredBeers();
  let changed = false;
  Object.keys(pending).forEach((id) => {
    const have = stored[id];
    if (!have) return;
    Object.keys(pending[id]).forEach((f) => {
      if (have[f] === pending[id][f]) { delete pending[id][f]; changed = true; }
    });
    if (!Object.keys(pending[id]).length) delete pending[id];
  });
  if (changed) storePending();
}

export function hasUnsynced() {
  return state.unsynced || Object.keys(pending).length > 0;
}

export function myName() {
  const me = state.people[state.user.uid];
  return me ? me.name : state.member.name;
}

export function setMyName(name) { writeMine({ name }); }

/* Everyone's scores for one beer: [{ uid, name, mine, rec, avg }], best first. */
export function scoresFor(beerId) {
  const list = Object.keys(state.people)
    .filter((uid) => uid !== state.user.uid)
    .map((uid) => ({ uid, name: state.people[uid].name, mine: false, rec: cleanRecord(state.people[uid].beers[beerId]) }));
  list.push({ uid: state.user.uid, name: myName(), mine: true, rec: myScore(beerId) });
  return list
    .filter((s) => hasData(s.rec))
    .map((s) => ({ ...s, avg: average(s.rec) }))
    .sort((a, b) => (b.avg === null ? -1 : b.avg) - (a.avg === null ? -1 : a.avg) || a.name.localeCompare(b.name, 'en-GB'));
}

/* beerId -> { group, count, mine }. The group average is the mean of each
   person's own average, so everyone counts once. */
export function beerStats() {
  const stats = {};
  allBeers().forEach((b) => {
    const avgs = scoresFor(b.id).filter((s) => s.avg !== null);
    const mine = avgs.find((s) => s.mine);
    stats[b.id] = { group: mean(avgs.map((s) => s.avg)), count: avgs.length, mine: mine ? mine.avg : null };
  });
  return stats;
}

/* ---------------- Backup ---------------- */

export function previewImport(text) { return readBackup(text, allBeers()); }

export function runImport(plan) {
  plan.newBeers.forEach((b) => createBeer(b).catch(() => {
    if (!getBeer(b.id)) onError(b.beer + ' could not be added');
  }));
  Object.keys(plan.scores).forEach((id) => {
    pending[id] = { ...plan.scores[id] };
  });
  unsent = true;
  storePending();
  flush();
}

export function exportMine(breweryOrder) {
  return {
    app: 'beer-notebook',
    version: 1,
    exportedAt: new Date().toISOString(),
    beers: allBeers().map((b) => {
      const rec = myScore(b.id);
      const out = { id: b.id, brewery: b.brewery, beer: b.beer, style: b.style };
      USER_FIELDS.forEach((f) => { out[f] = rec[f]; });
      if (b.custom) { out.custom = true; out.added = b.addedAt || null; }
      return out;
    }),
    breweryOrder
  };
}

/* ---------------- Friends (admin) ---------------- */

export function addMember(email, name) {
  return setDoc(doc(db, 'members', email), { name, admin: false, addedAt: Date.now() });
}

export function removeMember(member, deleteScores) {
  const batch = writeBatch(db);
  batch.delete(doc(db, 'members', member.email));
  if (deleteScores && member.uid) batch.delete(doc(db, 'scores', member.uid));
  return batch.commit();
}
