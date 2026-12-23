/* Beer Notebook – the screens. Plain JavaScript, no build step.
   Data and sign-in are in store.js; the scoring rules are in logic.js. */
import { firebaseConfig, useEmulators } from './config.js';
import {
  SCORE_FIELDS, SCORE_LABELS, BUY_OPTIONS, MAX_NOTES, MAX_TEXT, UNKNOWN_BREWERY,
  mean, compareAverages, fmtAvg, fmtPrice, fmtNumber, parseNumber, esc, normalise, plural, findBeer
} from './logic.js';

const PREFS_KEY = 'beerNotebook.prefs.v1'; // search text, ranking choice, brewery order

const app = document.getElementById('app');
const titleEl = document.getElementById('title');
const backBtn = document.getElementById('backBtn');
const tabbar = document.getElementById('tabbar');
const toastEl = document.getElementById('toast');
const offlineBar = document.getElementById('offlineBar');

let store = null;          // store.js, once loaded
const prefs = { query: '', rankOf: 'beers', rankBy: 'group', breweryOrder: [] };
try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREFS_KEY))); } catch (e) { /* defaults */ }
if (!Array.isArray(prefs.breweryOrder)) prefs.breweryOrder = [];

// Breweries opened since the app started. Everything starts collapsed.
let openBreweries = Object.create(null);
// While searching, every matching brewery opens; folding one is temporary.
let searchCollapsed = Object.create(null);
let scrollPositions = {};
let inAppNavigations = 0;
let currentRoute = '';
let beerTab = 'mine';      // 'mine' or 'everyone'
let refresh = null;        // redraws the live parts of the current screen
let drag = null;           // a brewery being dragged
let signInLink = null;     // set when the app was opened from a sign-in email
let linkSentTo = '';

function savePrefs() {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) { /* not important */ }
}

/* ---------------- UI helpers ---------------- */

const $ = (id) => document.getElementById(id);
const all = (selector, root) => Array.from((root || app).querySelectorAll(selector));

let toastTimer = null;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), Math.max(2200, msg.length * 70));
}

function setChrome(title, showBack, tab) {
  titleEl.textContent = title;
  backBtn.classList.toggle('is-hidden', !showBack);
  backBtn.parentElement.classList.toggle('no-back', !showBack);
  backBtn.setAttribute('aria-hidden', String(!showBack));
  backBtn.tabIndex = showBack ? 0 : -1;
  all('a', tabbar).forEach((a) => {
    if (a.getAttribute('data-tab') === tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

/* Live updates arrive at any time, so only touch the page if something
   changed, and keep the keyboard focus where it was. */
function setHtml(el, html) {
  if (el.shown === html) return;
  const active = document.activeElement;
  let key = null;
  if (el.contains(active)) {
    for (const attr of ['href', 'data-brewery']) {
      if (active.hasAttribute(attr)) key = [attr, active.getAttribute(attr)];
    }
  }
  el.innerHTML = html;
  el.shown = html;
  if (key) {
    const again = all('[' + key[0] + ']', el).find((x) => x.getAttribute(key[0]) === key[1]);
    if (again) again.focus({ preventScroll: true });
  }
}

function segmented(name, label, options, current, extra) {
  return '<div class="segmented two ' + (extra || '') + '" role="group" aria-label="' + label + '">' +
    options.map((o) => '<button type="button" data-' + name + '="' + o[0] + '" aria-pressed="' + (o[0] === current) + '">' + esc(o[1]) + '</button>').join('') +
    '</div>';
}

function bindSegmented(name, onPick) {
  const buttons = all('[data-' + name + ']');
  buttons.forEach((btn) => btn.addEventListener('click', () => {
    buttons.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    onPick(btn.getAttribute('data-' + name));
  }));
}

backBtn.addEventListener('click', () => {
  if (inAppNavigations > 0) history.back();
  else location.hash = '#/';
});

function updateOnline() { offlineBar.hidden = navigator.onLine; }
window.addEventListener('online', updateOnline);
window.addEventListener('offline', updateOnline);
updateOnline();

/* ---------------- Routing ---------------- */

function route() {
  refresh = null;
  const ready = store && store.state.status === 'ready' && !signInLink;
  document.body.classList.toggle('gated', !ready);
  if (!ready) { renderGate(); return; }

  const hash = location.hash || '#/';
  if (currentRoute) scrollPositions[currentRoute] = window.scrollY;
  const fromBeer = /^#\/beer\//.test(currentRoute);
  currentRoute = hash;

  const m = hash.match(/^#\/beer\/(.+)$/);
  if (m) {
    let id = m[1];
    try { id = decodeURIComponent(id); } catch (e) { /* use it as it is */ }
    renderBeer(id);
  }
  else if (hash === '#/rankings') renderRankings();
  else if (hash === '#/add') renderAdd();
  else if (hash === '#/more') renderMore();
  else if (hash === '#/import') renderImport();
  else if (hash === '#/friends' && store.state.member.admin) renderFriends();
  else renderList();

  // Coming back from a beer returns to the same place in the list.
  window.scrollTo(0, fromBeer && !m ? scrollPositions[hash] || 0 : 0);
}

window.addEventListener('hashchange', () => {
  inAppNavigations++;
  if (store) store.flush();
  route();
});

/* ---------------- Signing in ---------------- */

function gate(title, text, body) {
  setChrome('Beer Notebook', false, '');
  app.innerHTML = '<div class="gate"><div class="gate-head"><img src="/icons/icon-192.png" alt="">' +
    '<h2>' + title + '</h2><p>' + text + '</p></div>' + (body || '') + '</div>';
}

const signOutButton = '<button type="button" class="btn" id="signOut">Sign out</button>';

function renderGate() {
  currentRoute = '';
  const status = store ? store.state.status : 'loading';
  if (signInLink) return renderLinkArrived();
  if (status === 'signedOut') return renderSignIn();
  if (status === 'notInvited') {
    gate('Not on the list', 'You are signed in as <span class="email">' + esc(store.state.user.email) + '</span>',
      '<section class="card"><p>That address is not on the invite list. Ask Nick to add exactly this address, then tap Try again. If you were invited with a different one, sign out and use that.</p>' +
      '<button type="button" class="btn btn-primary" id="retry">Try again</button>' + signOutButton + '</section>');
  } else if (status === 'needsConnection') {
    gate('Almost there', 'Connect to the internet once to finish signing in. After that it works offline.', signOutButton);
  } else {
    gate('Beer Notebook', 'Loading…');
    return;
  }
  if ($('retry')) $('retry').addEventListener('click', () => location.reload());
  $('signOut').addEventListener('click', doSignOut);
}

function renderSignIn() {
  gate('Beer Notebook', 'Alcohol-free beers, scored with friends.',
    '<section class="card"><button type="button" class="btn btn-primary" id="google">Continue with Google</button>' +
      '<p class="hint">Use the address you were invited with.</p></section>' +
    '<section class="card"><h2>Or use an email link</h2><p>No password needed.</p>' +
      '<form id="emailForm" novalidate><div class="field"><label for="email">Your email</label>' +
      '<input id="email" class="input" type="email" autocomplete="email" autocapitalize="off" autocorrect="off" spellcheck="false" value="' + esc(linkSentTo || store.rememberedEmail()) + '"></div>' +
      '<button type="submit" class="btn" id="sendBtn">Email me a link</button></form></section>' +
    '<section class="card" id="pasteCard"><h2>Got the email?</h2>' +
      '<p>Open the link in it, tap <strong>Copy sign-in link</strong> on the page that appears, then come back and paste it here.</p>' +
      '<form id="linkForm" novalidate><div class="field"><label for="link">Sign-in link</label>' +
      '<input id="link" class="input" type="url" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="https://…"></div>' +
      '<button type="submit" class="btn" id="linkBtn">Sign in with this link</button></form></section>');
  window.scrollTo(0, 0);

  $('google').addEventListener('click', () => {
    store.signInWithGoogle().catch((e) => {
      if (!/popup-closed|cancelled-popup/.test(e.code || '')) toast(signInError(e));
    });
  });

  $('emailForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const email = $('email').value.trim();
    if (!isEmail(email)) { toast('Please enter your email address'); $('email').focus(); return; }
    busy($('sendBtn'), store.sendLink(email).then(() => {
      linkSentTo = email;
      toast('Email sent. It can take a minute; check your junk folder too.');
      if ($('pasteCard')) $('pasteCard').scrollIntoView({ block: 'center' });
    }));
  });

  $('linkForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const url = $('link').value.trim();
    const email = $('email').value.trim();
    if (!store.isSignInLink(url)) { toast('That is not a sign-in link. Copy the whole link from the email.'); return; }
    if (!isEmail(email)) { toast('Enter your email address above first'); $('email').focus(); return; }
    busy($('linkBtn'), store.signInWithLink(email, url));
  });
}

/* Opened from the email. On iPhone that is Safari, never the Home Screen app,
   and a link works only once, so do not use it up without asking. */
function renderLinkArrived() {
  gate('Finish signing in', 'Where do you use Beer Notebook?',
    '<section class="card"><h2>In the Home Screen app</h2><p>Copy the link, open the app and paste it under “Got the email?”.</p>' +
      '<button type="button" class="btn btn-primary" id="copyLink">Copy sign-in link</button></section>' +
    '<section class="card"><h2>Here in this browser</h2>' +
      '<form id="hereForm" novalidate><div class="field"><label for="email">Your email</label>' +
      '<input id="email" class="input" type="email" autocomplete="email" autocapitalize="off" autocorrect="off" spellcheck="false" value="' + esc(store.rememberedEmail()) + '"></div>' +
      '<button type="submit" class="btn" id="hereBtn">Sign in here</button></form></section>');
  $('copyLink').addEventListener('click', () => {
    copyText(signInLink).then(() => toast('Link copied. Now open the app and paste it.'), () => toast('Could not copy the link'));
  });
  $('hereForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const email = $('email').value.trim();
    if (!isEmail(email)) { toast('Please enter your email address'); return; }
    busy($('hereBtn'), store.signInWithLink(email, signInLink).then(finishLink));
  });
}

function finishLink() {
  signInLink = null;
  history.replaceState(null, '', '/');
  route();
}

function isEmail(s) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s); }

/* Disable a button while something runs, and explain any failure. */
function busy(btn, promise) {
  btn.disabled = true;
  return promise.catch((e) => toast(signInError(e))).then(() => { btn.disabled = false; });
}

function signInError(e) {
  const code = (e && e.code) || '';
  if (/network/.test(code)) return 'No connection. Try again when you are online.';
  if (/quota|too-many/.test(code)) return 'No more sign-in emails can be sent today. Use Google, or try tomorrow.';
  if (/invalid-action-code|expired/.test(code)) return 'That link has expired or was already used. Send a new one.';
  if (/invalid-email/.test(code)) return 'That email does not match the link.';
  if (/popup-blocked/.test(code)) return 'The Google window was blocked. Allow pop-ups, or use an email link.';
  if (/unauthorized|operation-not-allowed|configuration-not-found/.test(code)) return 'Sign-in is not fully set up yet (' + code + ').';
  return 'Sign-in did not work. Please try again.' + (code ? ' (' + code + ')' : '');
}

async function doSignOut() {
  if (store.state.status === 'ready' && store.hasUnsynced()) {
    toast('Sending your last scores…');
    if (!(await store.syncNow(5000)) &&
        !confirm('Some of your scores have not synced yet. If you sign out now they will be lost. Sign out anyway?')) return;
  }
  await store.leave();
  location.hash = '';
  location.reload();
}

/* ---------------- Beers ---------------- */

function renderList() {
  setChrome('Beer Notebook', false, 'list');
  app.innerHTML =
    '<div class="summary"><strong id="scoredCount"></strong>' +
      '<button type="button" class="btn btn-small" id="foldAll"></button></div>' +
    '<div class="search">' +
      '<label for="search" class="label" hidden>Search</label>' +
      '<input id="search" class="input" type="search" placeholder="Search beers, breweries, styles" ' +
        'autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" value="' + esc(prefs.query) + '">' +
    '</div>' +
    '<div id="results"></div>';

  const search = $('search');
  search.addEventListener('input', () => {
    prefs.query = search.value;
    searchCollapsed = Object.create(null);
    savePrefs();
    renderResults();
  });
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') search.blur(); });

  $('foldAll').addEventListener('click', () => {
    const names = breweryNames(store.allBeers());
    const anyOpen = names.some((n) => openBreweries[n]);
    openBreweries = Object.create(null);
    if (!anyOpen) names.forEach((n) => { openBreweries[n] = true; });
    renderResults();
  });

  $('results').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-brewery]');
    if (!btn) return;
    const name = btn.getAttribute('data-brewery');
    const set = searching() ? searchCollapsed : openBreweries;
    if (set[name]) delete set[name]; else set[name] = true;
    renderResults();
  });

  setupReorder($('results'));
  refresh = renderResults;
  renderResults();
}

function searching() { return normalise(prefs.query) !== ''; }

function breweryNames(beers) { return Array.from(new Set(beers.map((b) => b.brewery || UNKNOWN_BREWERY))); }

/* Brewery average = mean of the averages of its scored beers, so each beer
   counts once. key is 'group' or 'mine'. */
function breweryStats(beers, stats, name, key) {
  const list = beers.filter((b) => (b.brewery || UNKNOWN_BREWERY) === name);
  const avgs = list.map((b) => stats[b.id][key]).filter((a) => a !== null);
  return { name, total: list.length, scored: avgs.length, avg: mean(avgs) };
}

/* Breweries dragged into place come first, in that order; new ones follow. */
function applyBreweryOrder(names) {
  const place = (n) => { const i = prefs.breweryOrder.indexOf(n); return i === -1 ? prefs.breweryOrder.length : i; };
  return names.slice().sort((a, b) => place(a) - place(b));
}

function saveOrderFromDom(results) {
  let shown = Array.prototype.map.call(results.querySelectorAll('.group'), function (g) {
    return g.getAttribute('data-group');
  });
  let rest = prefs.breweryOrder.filter(function (n) { return shown.indexOf(n) === -1; });
  prefs.breweryOrder = shown.concat(rest);
  savePrefs();
}

/* Drag a brewery by its handle. While dragging, every brewery folds down to
   its header so the list is short and easy to move through. */
function setupReorder(results) {

  function groupsList() { return Array.prototype.slice.call(results.querySelectorAll('.group')); }

  function start(e, handle) {
    let el = handle.closest('.group');
    let grab = e.clientY - el.getBoundingClientRect().top;
    results.classList.add('reordering');
    let items = groupsList();
    let tops = items.map(function (g) { return g.getBoundingClientRect().top + window.scrollY; });
    let index = items.indexOf(el);
    let step = items.length > 1 ? Math.abs(tops[1] - tops[0]) : el.offsetHeight;
    el.classList.add('dragging');
    drag = { el: el, handle: handle, id: e.pointerId, grab: grab, items: items, tops: tops,
             from: index, to: index, step: step, y: e.clientY, raf: 0 };
    try { handle.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    layout();
    drag.raf = requestAnimationFrame(autoScroll);
  }

  function layout() {
    let d = drag;
    let top = d.y + window.scrollY - d.grab;
    let offset = top - d.tops[d.from];
    d.el.style.transform = 'translateY(' + offset + 'px)';
    let centre = top + d.el.offsetHeight / 2;
    let to = 0;
    d.items.forEach(function (g, i) {
      if (i !== d.from && d.tops[i] + g.offsetHeight / 2 < centre) to++;
    });
    d.to = to;
    d.items.forEach(function (g, i) {
      if (i === d.from) return;
      let shift = 0;
      if (d.from < d.to && i > d.from && i <= d.to) shift = -d.step;
      if (d.from > d.to && i < d.from && i >= d.to) shift = d.step;
      g.style.transform = shift ? 'translateY(' + shift + 'px)' : '';
    });
  }

  function autoScroll() {
    if (!drag) return;
    let edge = 110;
    let bottomEdge = window.innerHeight - 170; // above the tab bar
    let speed = 0;
    if (drag.y < edge) speed = -Math.ceil((edge - drag.y) / 8);
    else if (drag.y > bottomEdge) speed = Math.ceil((drag.y - bottomEdge) / 8);
    if (speed) { window.scrollBy(0, speed); layout(); }
    drag.raf = requestAnimationFrame(autoScroll);
  }

  function finish(commit) {
    let d = drag;
    if (!d) return;
    drag = null;
    cancelAnimationFrame(d.raf);
    d.items.forEach(function (g) { g.style.transform = ''; });
    d.el.classList.remove('dragging');
    results.classList.remove('reordering');
    if (refresh) setTimeout(() => { if (refresh) refresh(); }, 0); // show anything that arrived meanwhile
    if (commit && d.to !== d.from) {
      let ref = d.items.filter(function (g) { return g !== d.el; })[d.to] || null;
      results.insertBefore(d.el, ref);
      saveOrderFromDom(results);
      toast('Order saved');
    }
  }

  results.addEventListener('pointerdown', function (e) {
    let handle = e.target.closest('.drag-handle');
    if (!handle || drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    start(e, handle);
  });
  results.addEventListener('pointermove', function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    drag.y = e.clientY;
    layout();
  });
  results.addEventListener('pointerup', function (e) {
    if (drag && e.pointerId === drag.id) finish(true);
  });
  results.addEventListener('pointercancel', function (e) {
    if (drag && e.pointerId === drag.id) finish(false);
  });
  // Belt and braces for iOS: stop the page scrolling under a drag.
  results.addEventListener('touchmove', function (e) {
    if (drag) e.preventDefault();
  }, { passive: false });

  // Keyboard: arrow keys on a handle move that brewery one place.
  results.addEventListener('keydown', function (e) {
    let handle = e.target.closest('.drag-handle');
    if (!handle || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    let el = handle.closest('.group');
    let sib = e.key === 'ArrowUp' ? el.previousElementSibling : el.nextElementSibling;
    if (!sib) return;
    if (e.key === 'ArrowUp') results.insertBefore(el, sib);
    else results.insertBefore(sib, el);
    saveOrderFromDom(results);
    handle.focus();
  });
}


function renderResults() {
  if (drag || !$('results')) return;
  const beers = store.allBeers();
  const stats = store.beerStats();
  const mine = beers.filter((b) => stats[b.id].mine !== null).length;
  $('scoredCount').textContent = mine + ' of ' + beers.length + ' scored';

  const fold = $('foldAll');
  fold.hidden = searching();
  fold.textContent = breweryNames(beers).some((n) => openBreweries[n]) ? 'Collapse all' : 'Expand all';

  const terms = normalise(prefs.query).split(/\s+/).filter(Boolean);
  const filtered = beers.filter((b) => {
    const hay = normalise(b.brewery + ' ' + b.beer + ' ' + b.style);
    return terms.every((t) => hay.includes(t));
  });
  if (!filtered.length) {
    setHtml($('results'), '<p class="empty">' + (searching() ? 'No beers match “' + esc(prefs.query) + '”.' : 'Loading the beers…') + '</p>');
    return;
  }

  const groups = applyBreweryOrder(breweryNames(filtered));
  const canReorder = !searching() && groups.length > 1;
  setHtml($('results'), groups.map((g, i) => {
    // Inside every brewery: highest group average first, unscored beers last.
    const list = filtered.filter((b) => (b.brewery || UNKNOWN_BREWERY) === g)
      .sort((a, b) => compareAverages(stats[a.id].group, stats[b.id].group));
    // Totals always cover the whole brewery, even while searching.
    const s = breweryStats(beers, stats, g, 'group');
    const open = searching() ? !searchCollapsed[g] : !!openBreweries[g];
    return '<section class="group' + (open ? '' : ' is-collapsed') + '" data-group="' + esc(g) + '">' +
      '<div class="group-head"><h2><button type="button" class="group-toggle" data-brewery="' + esc(g) + '" aria-expanded="' + open + '" aria-controls="grp-' + i + '">' +
        '<span class="group-chevron" aria-hidden="true">›</span>' +
        '<span class="group-text"><span class="group-name">' + esc(g) + '</span>' +
          '<span class="group-count">' + plural(s.total, 'beer') + ' · ' + s.scored + ' scored</span></span>' +
        scoreBadge(s.avg, 'Group average') +
      '</button></h2>' +
      (canReorder ? '<button type="button" class="drag-handle" aria-label="Move ' + esc(g) + '. Drag, or use the up and down arrow keys">' +
        '<span aria-hidden="true">≡</span></button>' : '') +
      '</div><ul class="rows" id="grp-' + i + '">' +
      list.map((b) => beerRow(b, stats[b.id].group, [b.style, whoScored(stats[b.id])])).join('') +
      '</ul></section>';
  }).join(''));
}

function whoScored(s) {
  if (!s.count) return '';
  return (s.mine === null ? '' : 'You ' + fmtAvg(s.mine) + ' · ') + plural(s.count, 'score');
}

function scoreBadge(avg, label) {
  return '<span class="row-score' + (avg !== null ? ' has-score' : '') + '" role="img" aria-label="' + label + ' ' +
    (avg === null ? 'not scored' : fmtAvg(avg)) + '">' + fmtAvg(avg) + '</span>';
}

function beerRow(b, avg, lines, rank) {
  return '<li><a class="row" href="#/beer/' + encodeURIComponent(b.id) + '">' +
    (rank ? '<span class="row-rank">' + rank + '</span>' : '') +
    '<span class="row-main"><span class="row-name">' + esc(b.beer) + '</span>' +
    lines.filter(Boolean).map((l) => '<span class="row-meta">' + esc(l) + '</span>').join('') + '</span>' +
    scoreBadge(avg, 'Average') +
    '<span class="row-chevron" aria-hidden="true">›</span></a></li>';
}

/* ---------------- Rankings ---------------- */

function renderRankings() {
  setChrome('Rankings', false, 'rankings');
  app.innerHTML =
    segmented('rankof', 'What to rank', [['beers', 'Beers'], ['breweries', 'Breweries']], prefs.rankOf, 'tight') +
    segmented('rankby', 'Whose scores', [['group', 'Group average'], ['mine', 'My scores']], prefs.rankBy) +
    '<div id="ranking"></div>';
  bindSegmented('rankof', (v) => { prefs.rankOf = v; savePrefs(); draw(); });
  bindSegmented('rankby', (v) => { prefs.rankBy = v; savePrefs(); draw(); });
  refresh = draw;
  draw();

  function draw() {
    const beers = store.allBeers();
    const stats = store.beerStats();
    const key = prefs.rankBy === 'mine' ? 'mine' : 'group';
    let rows;
    if (prefs.rankOf === 'breweries') {
      // Best first; ties go to the brewery with more scored beers.
      const list = breweryNames(beers).map((n) => breweryStats(beers, stats, n, key)).filter((s) => s.avg !== null)
        .sort((a, b) => compareAverages(a.avg, b.avg) || b.scored - a.scored || a.name.localeCompare(b.name, 'en-GB'));
      const ranks = rankNumbers(list.map((s) => s.avg));
      rows = list.map((s, i) => '<li><div class="row plain-row"><span class="row-rank">' + ranks[i] + '</span>' +
        '<span class="row-main"><span class="row-name">' + esc(s.name) + '</span>' +
        '<span class="row-meta">' + s.scored + ' of ' + plural(s.total, 'beer') + ' scored</span></span>' +
        scoreBadge(s.avg, 'Average') + '</div></li>');
    } else {
      // Best first; ties go to the beer more people have scored.
      const list = beers.filter((b) => stats[b.id][key] !== null)
        .sort((a, b) => compareAverages(stats[a.id][key], stats[b.id][key]) ||
          stats[b.id].count - stats[a.id].count || a.beer.localeCompare(b.beer, 'en-GB'));
      const ranks = rankNumbers(list.map((b) => stats[b.id][key]));
      rows = list.map((b, i) => beerRow(b, stats[b.id][key],
        [b.brewery, key === 'group' ? whoScored(stats[b.id]) : 'Group ' + fmtAvg(stats[b.id].group)], ranks[i]));
    }
    setHtml($('ranking'), rows.length ? '<ul class="rows">' + rows.join('') + '</ul>'
      : '<p class="empty">' + (key === 'mine' ? 'You have not scored any beers yet.' : 'No scores yet. Be the first!') + '</p>');
  }
}

/* Equal averages share a place: 1, 2, 2, 4. */
function rankNumbers(avgs) {
  const ranks = [];
  avgs.forEach((a, i) => { ranks.push(i && compareAverages(avgs[i - 1], a) === 0 ? ranks[i - 1] : i + 1); });
  return ranks;
}

/* ---------------- One beer ---------------- */

function renderBeer(id) {
  const beer = store.getBeer(id);
  if (!beer) {
    setChrome('Not found', true, 'list');
    app.innerHTML = '<p class="empty">That beer could not be found.</p><a class="btn" href="#/">Back to the list</a>';
    refresh = () => { if (store.getBeer(id)) route(); };
    return;
  }
  setChrome(beer.brewery, true, 'list');

  let html =
    '<div class="beer-head">' +
      '<div class="beer-title"><h2>' + esc(beer.beer) + '</h2><p>' + esc(beer.style || beer.brewery) + '</p></div>' +
      '<div class="avg mine" id="myAvg"><span class="avg-value"></span><span class="avg-label">You</span></div>' +
      '<div class="avg" id="groupAvg"><span class="avg-value"></span><span class="avg-label">Group</span></div>' +
    '</div>' +
    segmented('beertab', 'Show', [['mine', 'My scores'], ['everyone', 'Everyone']], beerTab) +
    '<div id="minePanel">';

  SCORE_FIELDS.forEach((f) => {
    html += '<div class="score-block" data-field="' + f + '">' +
      '<div class="score-head"><span class="label" id="lbl-' + f + '">' + SCORE_LABELS[f] + '</span><span class="current" id="cur-' + f + '"></span></div>' +
      '<div class="score-grid" role="group" aria-labelledby="lbl-' + f + '">';
    for (let n = 1; n <= 10; n++) html += '<button type="button" data-score="' + n + '" aria-pressed="false">' + n + '</button>';
    html += '</div></div>';
  });

  html += '<div class="score-block">' +
    '<div class="score-head"><span class="label" id="lbl-buy">Buy again?</span></div>' +
    '<div class="choice-grid" role="group" aria-labelledby="lbl-buy">' +
    BUY_OPTIONS.map((o) => '<button type="button" data-value="' + o[0] + '" aria-pressed="false">' + o[1] + '</button>').join('') +
    '</div><p class="hint">Tap a selected button again to clear it.</p></div>' +
    '<div class="two-col">' +
    '<div class="field"><label for="price">Price</label>' +
      '<div class="prefix-input"><span>£</span><input id="price" class="input" type="text" inputmode="decimal" autocomplete="off" placeholder="0.00"></div></div>' +
    '<div class="field"><label for="abv">ABV</label>' +
      '<div class="suffix-input"><input id="abv" class="input" type="text" inputmode="decimal" autocomplete="off" placeholder="0.5"><span>%</span></div></div>' +
    '</div>' +
    '<div class="field"><label for="notes">Notes</label>' +
    '<textarea id="notes" class="input" rows="7" maxlength="' + MAX_NOTES + '" placeholder="What did you think?"></textarea></div>' +
    '<p class="saved-note">Everything saves as you go. Your friends can see your scores and notes.</p>' +
    '<button type="button" class="btn btn-danger" id="deleteBeer" hidden>Delete this beer</button>' +
    '</div><div id="everyonePanel"></div>';
  app.innerHTML = html;

  const price = $('price'), abv = $('abv'), notes = $('notes');

  bindSegmented('beertab', (v) => { beerTab = v; draw(); });
  all('[data-score]').forEach((btn) => btn.addEventListener('click', () => {
    const field = btn.closest('[data-field]').getAttribute('data-field');
    const n = Number(btn.getAttribute('data-score'));
    save(field, store.myScore(id)[field] === n ? null : n);
  }));
  all('[data-value]').forEach((btn) => btn.addEventListener('click', () => {
    const v = btn.getAttribute('data-value');
    save('buyAgain', store.myScore(id).buyAgain === v ? '' : v);
  }));
  notes.addEventListener('input', () => save('notes', notes.value));
  bindNumber(price, 'price', fmtPrice, 1000);
  bindNumber(abv, 'abv', fmtNumber, 100);

  $('deleteBeer').addEventListener('click', () => {
    if (!confirm('Delete “' + beer.beer + '” for everyone? This cannot be undone.')) return;
    refresh = null;
    store.deleteBeer(id);
    toast('Beer deleted');
    location.hash = '#/';
  });

  refresh = draw;
  draw();

  function save(field, value) {
    store.setField(id, field, value);
    draw();
  }

  function bindNumber(input, field, format, max) {
    const read = () => {
      const n = parseNumber(input.value);
      return n === undefined || n > max ? undefined : n;
    };
    input.addEventListener('input', () => { if (read() !== undefined) save(field, read()); });
    input.addEventListener('blur', () => {
      if (read() === undefined) toast('That ' + (field === 'price' ? 'price' : 'ABV') + ' does not look right');
      input.value = format(store.myScore(id)[field]);
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
  }

  function draw() {
    if (!store.getBeer(id)) { route(); return; }
    const mine = store.myScore(id);
    const scores = store.scoresFor(id);
    const stats = store.beerStats()[id];
    showAverage($('myAvg'), stats.mine);
    showAverage($('groupAvg'), stats.group);
    $('minePanel').hidden = beerTab !== 'mine';
    $('everyonePanel').hidden = beerTab !== 'everyone';
    all('[data-beertab="everyone"]')[0].textContent = 'Everyone (' + scores.length + ')';

    SCORE_FIELDS.forEach((f) => {
      $('cur-' + f).textContent = mine[f] === null ? 'Not scored' : mine[f] + ' / 10';
      all('[data-field="' + f + '"] [data-score]').forEach((btn) =>
        btn.setAttribute('aria-pressed', String(Number(btn.getAttribute('data-score')) === mine[f])));
    });
    all('[data-value]').forEach((btn) =>
      btn.setAttribute('aria-pressed', String(btn.getAttribute('data-value') === mine.buyAgain)));
    // Never change a box that is being typed in.
    if (document.activeElement !== price) price.value = fmtPrice(mine.price);
    if (document.activeElement !== abv) abv.value = fmtNumber(mine.abv);
    if (document.activeElement !== notes) notes.value = mine.notes;
    $('deleteBeer').hidden = !store.canDelete(beer);

    setHtml($('everyonePanel'), everyoneHtml(scores));
  }
}

function showAverage(box, avg) {
  box.querySelector('.avg-value').textContent = fmtAvg(avg);
  box.classList.toggle('has-score', avg !== null);
}

function everyoneHtml(scores) {
  if (!scores.length) return '<p class="empty">Nobody has scored this one yet.</p>';
  const tally = BUY_OPTIONS
    .map((o) => [o, scores.filter((s) => s.rec.buyAgain === o[0]).length])
    .filter((x) => x[1])
    .map((x) => '<span class="buy-' + x[0][0] + '">' + x[1] + ' ' + x[0][1].toLowerCase() + '</span>');
  const groupRec = {};
  SCORE_FIELDS.forEach((f) => { groupRec[f] = mean(scores.map((s) => s.rec[f])); });

  return '<section class="card"><div class="person-head"><h2>Group averages</h2></div>' +
      miniScores(groupRec, fmtAvg) +
      (tally.length ? '<p class="facts">Buy again: ' + tally.join(' · ') + '</p>' : '') + '</section>' +
    scores.map((s) => {
      const buy = BUY_OPTIONS.find((o) => o[0] === s.rec.buyAgain);
      const facts = [
        buy ? 'Buy again: <span class="buy-' + buy[0] + '">' + buy[1] + '</span>' : '',
        s.rec.price !== null ? '£' + fmtPrice(s.rec.price) : '',
        s.rec.abv !== null ? fmtNumber(s.rec.abv) + '% ABV' : ''
      ].filter(Boolean);
      return '<section class="card"><div class="person-head"><h2>' + esc(s.name) + (s.mine ? ' (you)' : '') + '</h2>' +
        scoreBadge(s.avg, 'Average') + '</div>' +
        miniScores(s.rec, (v) => (v === null ? '–' : String(v))) +
        (facts.length ? '<p class="facts">' + facts.join(' · ') + '</p>' : '') +
        (s.rec.notes.trim() ? '<p class="person-notes">' + esc(s.rec.notes.trim()) + '</p>' : '') + '</section>';
    }).join('');
}

function miniScores(rec, format) {
  return '<dl class="mini-scores">' + SCORE_FIELDS.map((f) =>
    '<div><dt>' + (f === 'aftertaste' ? 'After' : SCORE_LABELS[f]) + '</dt><dd>' + format(rec[f]) + '</dd></div>').join('') + '</dl>';
}

/* ---------------- Add a beer ---------------- */

function renderAdd() {
  setChrome('Add beer', false, 'add');
  const field = (id, label, attrs) => '<div class="field"><label for="' + id + '">' + label + '</label>' +
    '<input id="' + id + '" class="input" autocomplete="off" autocapitalize="words" maxlength="' + MAX_TEXT + '" ' + attrs + '></div>';
  app.innerHTML =
    '<form id="addForm" class="card" novalidate>' +
      '<h2>New beer</h2><p>Adds it to everyone’s list. You can score it straight away.</p>' +
      field('fBrewery', 'Brewery', 'list="breweryList" required') +
      '<datalist id="breweryList">' + breweryNames(store.allBeers()).map((b) => '<option value="' + esc(b) + '">').join('') + '</datalist>' +
      field('fBeer', 'Beer', 'required') +
      field('fStyle', 'Style', 'placeholder="e.g. Pale Ale"') +
      '<button type="submit" class="btn btn-primary">Add and score it</button>' +
    '</form>';

  $('addForm').addEventListener('submit', (e) => {
    e.preventDefault();
    let brewery = $('fBrewery').value.trim();
    const name = $('fBeer').value.trim();
    if (!brewery || !name) {
      toast('Please enter the brewery and the beer');
      $(brewery ? 'fBeer' : 'fBrewery').focus();
      return;
    }
    const beers = store.allBeers();
    // "big drop" joins the existing "Big Drop" instead of making a second one.
    brewery = breweryNames(beers).find((n) => normalise(n) === normalise(brewery)) || brewery;
    const existing = findBeer(beers, brewery, name);
    const id = existing ? existing.id : store.addBeer(brewery, name, $('fStyle').value.trim());
    toast(existing ? 'That beer is already on the list' : 'Beer added');
    beerTab = 'mine';
    location.hash = '#/beer/' + encodeURIComponent(id);
  });
}

/* ---------------- More ---------------- */

function renderMore() {
  setChrome('More', false, 'more');
  const { member, user } = store.state;
  app.innerHTML =
    (member.admin ? '<section class="card"><h2>Friends</h2><p>Choose who can use the app.</p>' +
      '<a class="btn btn-primary" href="#/friends">Manage friends</a></section>' : '') +
    '<section class="card"><h2>You</h2><p>Signed in as <span class="email">' + esc(user.email) + '</span><br><span id="syncState"></span></p>' +
      '<form id="nameForm" novalidate><div class="field"><label for="myName">Name your friends see</label>' +
      '<input id="myName" class="input" autocomplete="off" autocapitalize="words" maxlength="40" value="' + esc(store.myName()) + '"></div>' +
      '<button type="submit" class="btn">Save name</button></form></section>' +
    '<section class="card"><h2>Backup</h2><p>Bring in scores from the old Beer tasting app, or save a copy of yours.</p>' +
      '<a class="btn" href="#/import">Import scores</a>' +
      '<button type="button" class="btn" id="exportBtn">Export my scores</button></section>' +
    '<section class="card"><h2>Sign out</h2><p>Removes the shared scores from this phone. They stay safe online.</p>' + signOutButton + '</section>';

  refresh = () => { $('syncState').textContent = store.hasUnsynced() ? 'Some scores are waiting to sync.' : 'All your scores are synced.'; };
  refresh();
  $('nameForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('myName').value.trim();
    if (!name) { toast('Please enter a name'); return; }
    store.setMyName(name);
    $('myName').blur();
    toast('Name saved');
  });
  $('signOut').addEventListener('click', doSignOut);
  $('exportBtn').addEventListener('click', () => {
    const order = prefs.breweryOrder.length ? applyBreweryOrder(breweryNames(store.allBeers())) : [];
    const text = JSON.stringify(store.exportMine(order), null, 2);
    const name = 'beer-notebook-backup-' + new Date().toLocaleDateString('en-CA') + '.json';
    let file = null;
    try { file = new File([text], name, { type: 'application/json' }); } catch (e) { /* download instead */ }
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: 'Beer Notebook backup' }).catch((err) => {
        if (err && err.name !== 'AbortError') downloadFile(text, name);
      });
    } else {
      downloadFile(text, name);
    }
  });
}

/* ---------------- Import ---------------- */

function renderImport() {
  setChrome('Import', true, 'more');
  app.innerHTML =
    '<section class="card"><h2>From the old app</h2>' +
      '<p>In Beer tasting, open <strong>Backup</strong> and tap <strong>Export backup file</strong> or <strong>Copy backup to clipboard</strong>. Then choose or paste it here.</p>' +
      '<label class="btn btn-primary file-btn">Choose a backup file<input type="file" id="importFile" accept="application/json,.json,text/plain"></label></section>' +
    '<section class="card"><h2>Or paste it</h2>' +
      '<div class="field"><label for="pasteBox" hidden>Backup text</label>' +
      '<textarea id="pasteBox" class="input code" placeholder="Paste backup text here" autocapitalize="off" autocorrect="off" spellcheck="false"></textarea></div>' +
      '<button type="button" class="btn" id="pasteBtn">Import pasted text</button></section>' +
    '<p class="hint">Scores in the backup replace yours for the same beers. Beers left blank in the backup are ignored.</p>';

  $('importFile').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => { runImport(String(reader.result)); e.target.value = ''; };
    reader.onerror = () => toast('Could not read that file');
    reader.readAsText(f);
  });
  $('pasteBtn').addEventListener('click', () => {
    const text = $('pasteBox').value.trim();
    if (!text) { toast('Paste a backup first'); return; }
    runImport(text);
  });
}

function runImport(text) {
  let plan;
  try { plan = store.previewImport(text); } catch (e) { toast(e.message); return; }
  const count = Object.keys(plan.scores).length;
  if (!count && !plan.newBeers.length) { toast('There are no scores in that backup'); return; }
  const clashes = Object.keys(plan.scores).filter((id) => store.scoresFor(id).some((s) => s.mine)).length;
  const message = 'Import your scores for ' + plural(count, 'beer') + '?' +
    (clashes ? '\n\n' + clashes + ' of them will replace scores you already have here.' : '') +
    (plan.newBeers.length ? '\n\n' + plural(plan.newBeers.length, 'new beer') + ' will be added to everyone’s list.' : '');
  if (!confirm(message)) return;
  store.runImport(plan);
  if (plan.breweryOrder.length) { prefs.breweryOrder = plan.breweryOrder; savePrefs(); }
  toast('Imported ' + plural(count, 'beer'));
  location.hash = '#/';
}

/* ---------------- Friends (admin) ---------------- */

function renderFriends() {
  setChrome('Friends', true, 'more');
  app.innerHTML =
    '<form id="friendForm" class="card" novalidate><h2>Add a friend</h2>' +
      '<p>Use the email they will sign in with. For Google, that is their Google address.</p>' +
      '<div class="field"><label for="friendName">Name</label><input id="friendName" class="input" autocomplete="off" autocapitalize="words" maxlength="40"></div>' +
      '<div class="field"><label for="friendEmail">Email</label><input id="friendEmail" class="input" type="email" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></div>' +
      '<button type="submit" class="btn btn-primary">Add friend</button>' +
      '<button type="button" class="btn" id="shareApp">Send them the app link</button></form>' +
    '<h2 class="section-title" id="friendCount"></h2><div class="rows" id="friends"></div>';

  let removing = null; // email of the friend being removed
  refresh = draw;
  draw();

  $('friendForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('friendName').value.trim();
    const email = $('friendEmail').value.trim().toLowerCase();
    if (!name) { toast('Please enter their name'); $('friendName').focus(); return; }
    if (!isEmail(email) || email.includes('/')) { toast('Please enter their email address'); $('friendEmail').focus(); return; }
    if ((store.state.members || []).some((m) => m.email === email)) { toast('They are already on the list'); return; }
    store.addMember(email, name).catch(() => toast(name + ' could not be added'));
    e.target.reset();
    toast(name + ' added. Now send them the app link.');
  });

  $('shareApp').addEventListener('click', () => {
    const text = 'Join me on Beer Notebook: ' + location.origin + '\nOn iPhone, open it in Safari, tap Share, then Add to Home Screen, and sign in there.';
    if (navigator.share) navigator.share({ text }).catch(() => { /* closed */ });
    else copyText(text).then(() => toast('Message copied'), () => toast('Could not copy'));
  });

  $('friends').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-do]');
    if (!btn) return;
    const action = btn.getAttribute('data-do');
    if (action === 'ask') removing = btn.getAttribute('data-email');
    else {
      const member = store.state.members.find((m) => m.email === removing);
      removing = null;
      if (member && action !== 'cancel') {
        store.removeMember(member, action === 'removeAll').catch(() => toast(member.name + ' could not be removed'));
        toast(member.name + ' removed');
      }
    }
    draw();
  });

  function draw() {
    const members = store.state.members;
    $('friendCount').textContent = members ? plural(members.length, 'person', 'people') + ' on the list' : 'Loading…';
    setHtml($('friends'), (members || []).map((m) =>
      '<div class="friend"><div class="friend-line"><span class="row-main"><span class="row-name">' + esc(m.name) + (m.admin ? ' (admin)' : '') + '</span>' +
        '<span class="row-meta">' + esc(m.email) + '</span>' +
        '<span class="row-meta">' + (m.uid ? 'Has signed in' : 'Not signed in yet') + '</span></span>' +
        (m.email === store.state.user.email || m.admin || removing === m.email ? '' :
          '<button type="button" class="btn btn-danger btn-inline" data-do="ask" data-email="' + esc(m.email) + '" aria-label="Remove ' + esc(m.name) + '">Remove</button>') +
      '</div>' +
      (removing === m.email ? '<div class="btn-stack"><p class="hint">Remove ' + esc(m.name) + '? They lose access straight away.</p>' +
        '<button type="button" class="btn btn-danger" data-do="remove">Remove, keep their scores</button>' +
        (m.uid ? '<button type="button" class="btn btn-danger" data-do="removeAll">Remove and delete their scores</button>' : '') +
        '<button type="button" class="btn" data-do="cancel">Cancel</button></div>' : '') +
      '</div>').join(''));
  }
}

/* ---------------- Files and clipboard ---------------- */

function downloadFile(text, name) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1000);
}

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text);
  }
  return new Promise(function (resolve, reject) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    if (ok) resolve(); else reject();
  });
}

/* ---------------- Start-up ---------------- */

async function boot() {
  if (!useEmulators && !firebaseConfig.apiKey) {
    gate('Nearly ready', 'The Firebase settings have not been added to config.js yet.');
    return;
  }
  try {
    store = await import('./store.js');
  } catch (e) {
    gate('Could not load', 'Check your connection and try again.', '<button type="button" class="btn btn-primary" id="retry">Try again</button>');
    $('retry').addEventListener('click', () => location.reload());
    return;
  }
  store.start({
    change(what) {
      if (what === 'status') { if (!signInLink) route(); }
      else if (refresh) refresh();
    },
    error: toast
  });
  if (store.isSignInLink(location.href)) signInLink = location.href;
  route();
  store.loadSeed();
}
boot();

/* ---------------- Updates and offline support ---------------- */

/* A Home Screen app is rarely restarted: iOS just brings it back. So when it
   comes back to the front, look for a newer beer list and a newer app. */
let lastCheck = Date.now();
let swReg = null;
function checkForUpdates() {
  if (!store || Date.now() - lastCheck < 15000) return;
  lastCheck = Date.now();
  if (swReg) swReg.update().catch(() => { /* offline */ });
  store.loadSeed();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') checkForUpdates();
  else if (store) store.flush();
});
window.addEventListener('pagehide', () => { if (store) store.flush(); });
window.addEventListener('pageshow', (e) => { if (e.persisted) checkForUpdates(); });

if ('serviceWorker' in navigator) {
  let hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  // A new version of the app has taken over: reload to use it, but only from
  // the lists, never while someone is typing or scoring.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) { hadController = true; return; }
    const reloadIfIdle = () => {
      if (reloading || !['#/', '#/rankings'].includes(currentRoute)) return;
      reloading = true;
      location.reload();
    };
    reloadIfIdle();
    window.addEventListener('hashchange', reloadIfIdle);
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/service-worker.js', { scope: '/' }).then((reg) => {
      swReg = reg;
      reg.update();
    }).catch(() => { /* offline support unavailable */ });
  });
}
