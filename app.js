/* Hupage: retro pager + service apps.
   Demo mode: fake data, no server, everything in this browser (localStorage).
   Live mode: real pager numbers and pages through the Hupage API (Cloudflare Worker, see config.js). */
(() => {
'use strict';

const MAX_SLOTS = 20;
const PAGE_LIMIT = 20;          // characters per page, like a short coded pager message
const LS_BOOK = 'hupage.codebook.v1';
const LS_PREFS = 'hupage.prefs.v1';
const LS_CONTACTS = 'hupage.contacts.v1';
const LS_SENT = 'hupage.sent.v1';
const VERSION = 'v3';
const LS_ACCT = 'hupage.account.v1';
const LS_PAGES_LIVE = 'hupage.pages.live.v1';
const LS_LASTID = 'hupage.lastid.v1';
const POLL_MS = 15000;           // inbox poll while the app is visible (push covers the closed-app case)
const CFG = window.HUPAGE_CONFIG || {};
const API_BASE = resolveApiBase();
const API_READY = /^https?:\/\//.test(API_BASE) && !/REPLACE-ME/i.test(API_BASE);
// API base comes from config.js. For local testing only, ?api=http://127.0.0.1:PORT (localhost only) overrides it.
function resolveApiBase() {
  const isLocal = (u) => /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(u);
  try {
    const q = new URLSearchParams(location.search).get('api');
    if (q !== null) { const v = q.replace(/\/+$/, ''); if (isLocal(v)) localStorage.setItem('hupage.api', v); else localStorage.removeItem('hupage.api'); }
    const o = localStorage.getItem('hupage.api'); if (o && isLocal(o)) return o;
  } catch (e) {}
  return String(CFG.API_BASE || '').replace(/\/+$/, '');
}
const lk = (k) => k + '@' + API_BASE;   // live data is kept per server

const DEFAULT_BOOK = [
  { code: '0',  meaning: 'Heartbeat OK' },
  { code: '11', meaning: 'Order filled' },
  { code: '12', meaning: 'Order cancelled' },
  { code: '22', meaning: 'Order placed' },
  { code: '33', meaning: 'Stop-loss hit' },
  { code: '60', meaning: 'Level crossed' },
  { code: '77', meaning: 'Position closed' },
  { code: '99', meaning: 'Bot stopped / error' },
];

const $ = (id) => document.getElementById(id);
const lcd = $('lcd'), screen = $('screen'), slotEl = $('slot'), stLabel = $('stLabel'), led = $('led');

// ---------- state ----------
let book = loadBook();
let prefs = loadPrefs();
const LIVE = API_READY && prefs.live !== false;   // live by default once the server address is configured
let pages = [];                 // newest first; index 0 = slot 01
let view = 'standby';           // standby | read | menu | book | edit | confirm | info | help
let cur = 0;                    // index into pages while reading
let phase = 'code';             // code | meaning
let menuIdx = 0, bookIdx = 0, confirmIdx = 1;
let edit = null;                // { idx, field:'code'|'meaning', isNew }
let unread = 0;
let demoPaused = false, demoTimer = null, nextDemoAt = 0;
let audioCtx = null, audioUnlocked = false;
let litTimer = null;
let msg = null, msgTimer = null;   // transient LCD message { label, title, line }

function loadBook() {
  try { const b = JSON.parse(localStorage.getItem(LS_BOOK)); if (Array.isArray(b) && b.length) return b; } catch (e) {}
  return DEFAULT_BOOK.map(x => ({ ...x }));
}
function saveBook() { try { localStorage.setItem(LS_BOOK, JSON.stringify(book)); } catch (e) {} }
function loadPrefs() {
  const d = { mode: 'beep', night: false };
  try { return Object.assign(d, JSON.parse(localStorage.getItem(LS_PREFS)) || {}); } catch (e) { return d; }
}
function savePrefs() { try { localStorage.setItem(LS_PREFS, JSON.stringify(prefs)); } catch (e) {} }

const MENU = [
  { id: 'book',  label: () => 'CODEBOOK' },
  { id: 'mode',  label: () => 'ALERT: ' + ({ beep: 'BEEP', vibrate: 'VIBRATE', silent: 'SILENT' })[prefs.mode] },
  { id: 'night', label: () => 'NIGHT LIGHT: ' + (prefs.night ? 'ON' : 'OFF') },
  { id: 'demo',  label: () => 'DEMO FEED: ' + (demoPaused ? 'PAUSED' : 'ON'), show: () => !LIVE },
  { id: 'page',  label: () => LIVE ? 'TEST PAGE TO ME' : 'PAGE ME NOW' },
  { id: 'clear', label: () => 'CLEAR PAGES' },
  { id: 'reset', label: () => 'RESET MOCKUP', show: () => !LIVE },
  { id: 'help',  label: () => 'HOW TO USE' },
  { id: 'info',  label: () => 'ABOUT / INFO' },
  { id: 'exit',  label: () => 'EXIT MENU' },
].filter(m => !m.show || m.show());

// ---------- helpers ----------
const pad2 = (n) => String(n).padStart(2, '0');
function fmtTime(d) { return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }
function slotOf(i) { return pad2(i + 1); }

function meaningFor(p) {
  const parts = p.text.split(/\s+/);
  const entry = book.find(b => b.code === parts[0]);
  let m = entry ? entry.meaning : 'Unknown code ' + parts[0];
  const rest = parts.slice(1);
  const dir = { '^': 'UP', 'v': 'DOWN', 'V': 'DOWN' };
  const extra = rest.map(t => dir[t] || t).join(' ');
  return { m, extra };
}

// ---------- backlight ----------
function light(ms = 4000) {
  lcd.classList.add('lit');
  clearTimeout(litTimer);
  if (!prefs.night) litTimer = setTimeout(() => lcd.classList.remove('lit'), ms);
}
function applyNight() {
  lcd.classList.toggle('night', prefs.night);
  if (prefs.night) { clearTimeout(litTimer); lcd.classList.add('lit'); }
  $('btnNight').setAttribute('aria-pressed', String(prefs.night));
}

// ---------- audio / vibration ----------
function unlockAudio() {
  if (audioUnlocked) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    // silent buffer helps iOS unlock
    const b = audioCtx.createBuffer(1, 1, 22050), s = audioCtx.createBufferSource();
    s.buffer = b; s.connect(audioCtx.destination); s.start(0);
    audioUnlocked = true;
  } catch (e) {}
}
function tone(t0, dur, freq = 2730) {
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.type = 'square'; o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(0.12, t0 + 0.008);
  g.gain.setValueAtTime(0.12, t0 + dur - 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g); g.connect(audioCtx.destination);
  o.start(t0); o.stop(t0 + dur + 0.02);
}
function beepPattern() {
  if (!audioCtx) return;
  if (audioCtx.state === 'suspended') audioCtx.resume();
  const t = audioCtx.currentTime + 0.02;
  // classic beep-beep ... beep-beep
  tone(t, 0.09); tone(t + 0.16, 0.09);
  tone(t + 0.62, 0.09); tone(t + 0.78, 0.09);
}
function alertUser() {
  led.classList.add('on'); setTimeout(() => led.classList.remove('on'), 1200);
  lcd.classList.remove('arrive'); void lcd.offsetWidth; lcd.classList.add('arrive');
  if (prefs.mode === 'beep') beepPattern();
  else if (prefs.mode === 'vibrate' && navigator.vibrate) { try { navigator.vibrate([180, 90, 180, 400, 180, 90, 180]); } catch (e) {} }
}

// ---------- demo feed ----------
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
function makePage() {
  const spx = rnd(5960, 6040);
  const strike = Math.round(spx / 5) * 5 + pick([-20, -10, -5, 0, 5, 10, 20]);
  const cp = pick(['C', 'P']);
  const px = rnd(0.4, 6).toFixed(2);
  const kind = pick(['11', '11', '60', '60', '77', '77', '0', '22', '12', '33', '99']);
  let text;
  switch (kind) {
    case '11': text = '11 ' + strike + cp + ' ' + px; break;
    case '22': text = '22 ' + strike + cp + ' ' + px; break;
    case '12': text = '12 ' + strike + cp; break;
    case '33': text = '33 ' + strike + cp; break;
    case '60': { const lvl = Math.round(spx / 25) * 25; text = '60 ' + (lvl + rnd(-0.4, 0.4)).toFixed(2) + ' ' + (Math.random() < .5 ? '^' : 'v'); break; }
    case '77': { const pl = Math.round(rnd(-180, 260)); text = '77 ' + (pl >= 0 ? '+' : '-') + '$' + Math.abs(pl); break; }
    case '99': text = '99 ' + pick(['DATA GAP', 'CONN LOST', 'STOPPED']); break;
    default: text = '0 OK ' + spx.toFixed(2);
  }
  return { text: text.slice(0, PAGE_LIMIT), from: 'FORTUNA', at: new Date() };
}
function receivePage(p, opts = {}) {
  p = p || makePage();
  pages.unshift(p);
  if (pages.length > MAX_SLOTS) pages.length = MAX_SLOTS;
  unread++;
  if (!opts.quiet) { alertUser(); light(5000); }
  if (view === 'read' && cur < pages.length - 1) cur++;   // keep looking at the same page
  if (view === 'standby' || view === 'read') { view = 'read'; cur = 0; phase = 'code'; p.seen = true; unread = 0; }
  savePages();
  render();
}
function scheduleDemo() {
  clearTimeout(demoTimer);
  if (demoPaused) { nextDemoAt = 0; updateDemoNote(); return; }
  const wait = rnd(15000, 30000);
  nextDemoAt = Date.now() + wait;
  demoTimer = setTimeout(() => { receivePage(); scheduleDemo(); }, wait);
  updateDemoNote();
}
function updateDemoNote() { if (typeof refreshInfoSheet === 'function') refreshInfoSheet(); }

// ---------- rendering ----------
function renderStatus() {
  $('icBell').hidden = prefs.mode !== 'beep';
  $('icVibe').hidden = prefs.mode !== 'vibrate';
  $('icMute').hidden = prefs.mode !== 'silent';
  $('icNight').hidden = !prefs.night;
  $('icNew').hidden = unread === 0;
  const labels = { msg: msg ? msg.label : '', standby: LIVE && !acct ? 'SETUP' : '', read: phase === 'meaning' ? 'DECODED' : 'PAGE', menu: 'MENU', book: 'CODEBOOK', edit: 'EDIT', confirm: 'CODEBOOK', info: 'INFO', help: 'HELP' };
  stLabel.textContent = labels[view] || '';
  if (view === 'read' && pages[cur]) slotEl.textContent = slotOf(cur);
  else if (view === 'standby') slotEl.textContent = pages.length ? pad2(pages.length) : '';
  else if (view === 'book' || view === 'edit') slotEl.textContent = pad2(Math.min(bookIdx + 1, book.length + 1));
  else slotEl.textContent = '';
  updateBadge();
}

function listHtml(rows, sel, offset, count) {
  const start = Math.max(0, Math.min(sel - Math.floor(count / 2), rows.length - count));
  return '<div class="list">' + rows.slice(start, start + count).map((r, i) => {
    const idx = start + i;
    return '<div class="row' + (idx === sel ? ' sel' : '') + '"><span class="k">' + (idx === sel ? '\u25b8' : '&nbsp;') + '</span>' + r + '</div>';
  }).join('') + '</div>';
}

function render() {
  renderStatus();
  let h = '';
  if (view === 'standby') {
    const now = new Date();
    h = '<div class="clock">' + fmtTime(now) + '</div>' +
        '<div class="sub">' + (LIVE && !acct ? 'SET UP YOUR PAGER BELOW' : pages.length ? pages.length + (pages.length === 1 ? ' PAGE' : ' PAGES') + (unread ? ' / ' + unread + ' NEW' : '') + ' - PRESS READ' : 'NO PAGES') + '</div>';
  } else if (view === 'read') {
    const p = pages[cur];
    if (!p) { view = 'standby'; return render(); }
    if (phase === 'code') {
      const bigTxt = p.code != null ? p.code : p.text;
      h = '<div class="big' + (bigTxt.length > 12 ? ' long' : '') + '">' + esc(bigTxt) + '</div>' + (p.code != null && p.note ? '<div class="sub">' + esc(p.note) + '</div>' : '') +
          '<div class="from">' + (p.fromNum ? esc(p.fromNum) + ' &middot; ' : '') + fmtTime(p.at) + ' &middot; READ=DECODE</div>';
    } else {
      const { m, extra } = meaningFor(p);
      h = '<div class="mean">' + esc(m) + (extra ? ' ' + esc(extra) : '') + '</div>' +
          '<div class="sub">' + esc(p.text) + '</div><div class="from">FROM ' + esc(p.from) + (p.fromNum ? ' ' + esc(p.fromNum) : '') + ' &middot; ' + fmtTime(p.at) + '</div>';
    }
    if (p.id && !p.acked && document.visibilityState === 'visible') ackRead(p);
  } else if (view === 'msg') {
    h = '<div class="title">' + esc(msg ? msg.title : '') + '</div><div class="mean">' + esc(msg ? msg.line : '') + '</div>' + (msg && msg.hint ? '<div class="hint">' + esc(msg.hint) + '</div>' : '');
  } else if (view === 'menu') {
    h = '<div class="title">- MENU -</div>' + listHtml(MENU.map(m => '<span class="v">' + esc(m.label()) + '</span>'), menuIdx, 0, 5);
  } else if (view === 'book') {
    const rows = book.map(b => '<span class="k">' + esc(b.code) + '</span><span class="v">' + esc(b.meaning.toUpperCase()) + '</span>');
    rows.push('<span class="k">+</span><span class="v">ADD NEW CODE</span>');
    h = '<div class="title">CODEBOOK &middot; SELECT=EDIT</div>' + listHtml(rows, bookIdx, 0, 4);
  } else if (view === 'edit') {
    h = '<div class="title">' + (edit.isNew ? 'NEW CODE' : 'EDIT CODE ' + esc(book[edit.idx].code)) + '</div>' +
        '<div class="edit">CODE <input class="lcdin" id="inCode" maxlength="3" inputmode="numeric" value="' + esc(edit.code) + '" style="width:4em"></div>' +
        '<div class="edit"><input class="lcdin" id="inMean" maxlength="24" value="' + esc(edit.meaning) + '" aria-label="Meaning"></div>' +
        '<div class="hint">SEL=SAVE &middot; LEFT=CANCEL' + (edit.isNew ? '' : ' &middot; RIGHT=DELETE') + '</div>';
  } else if (view === 'confirm') {
    h = '<div class="mean">DELETE CODE ' + esc(book[edit.idx].code) + '?</div>' +
        listHtml(['<span class="v">YES, DELETE</span>', '<span class="v">NO, KEEP</span>'], confirmIdx, 0, 2);
  } else if (view === 'help') {
    h = '<div class="info">READ: SHOW PAGES, PRESS<br>AGAIN TO DECODE, AGAIN<br>FOR NEXT (OLDER) PAGE.<br>&lt; &gt;: STEP THRU PAGES<br>SELECT: MENU / CODEBOOK<br>TAP SCREEN: BACKLIGHT</div>';
  } else if (view === 'info') {
    h = '<div class="info">HUPAGE MOCKUP ' + VERSION.toUpperCase() + '<br>MOCKUP WITH DEMO DATA ONLY<br>NO SERVER - NOTHING IS SENT<br>DEMO FEED: FAKE FORTUNA PAGES<br>' + MAX_SLOTS + ' SLOTS, ' + PAGE_LIMIT + ' CHARS EACH<br>NEWEST = SLOT 01 &middot; SELECT = BACK</div>';
  }
  screen.innerHTML = h;
  if (view === 'edit') {
    const ic = $('inCode'), im = $('inMean');
    ic.addEventListener('input', () => { edit.code = ic.value.replace(/\D/g, ''); ic.value = edit.code; });
    im.addEventListener('input', () => { edit.meaning = im.value; });
    [ic, im].forEach(el => el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); saveEdit(); }
      if (e.key === 'Escape') { e.preventDefault(); view = 'book'; render(); }
    }));
    (edit.field === 'code' ? ic : im).focus({ preventScroll: true });
  }
}

// ---------- actions ----------
function pressRead() {
  light();
  if (view === 'msg') { view = 'standby'; clearTimeout(msgTimer); render(); return; }
  if (view === 'standby') {
    if (pages.length) { view = 'read'; cur = 0; phase = 'code'; unread = 0; pages[0].seen = true; }
  } else if (view === 'read') {
    unread = 0;
    if (phase === 'code') phase = 'meaning';
    else if (cur < pages.length - 1) { cur++; phase = 'code'; }
    else { view = 'standby'; }
  } else if (view === 'menu') { menuIdx = (menuIdx + 1) % MENU.length; }
  else if (view === 'book') { bookIdx = (bookIdx + 1) % (book.length + 1); }
  else if (view === 'confirm') { confirmIdx = 1 - confirmIdx; }
  else if (view === 'help' || view === 'info') { view = 'menu'; }
  else if (view === 'edit') { saveEdit(); }
  render();
}
function pressSelect() {
  light();
  if (view === 'msg') { view = 'standby'; clearTimeout(msgTimer); render(); return; }
  if (view === 'standby' || view === 'read') { view = 'menu'; menuIdx = 0; }
  else if (view === 'menu') {
    const id = MENU[menuIdx].id;
    if (id === 'book') { view = 'book'; bookIdx = 0; }
    else if (id === 'mode') { const order = ['beep', 'vibrate', 'silent']; setMode(order[(order.indexOf(prefs.mode) + 1) % 3]); }
    else if (id === 'night') { prefs.night = !prefs.night; savePrefs(); applyNight(); }
    else if (id === 'demo') { demoPaused = !demoPaused; scheduleDemo(); }
    else if (id === 'page') { view = 'standby'; render(); if (LIVE) sendTestToSelf(); else receivePage(); return; }
    else if (id === 'clear') { pages = []; unread = 0; view = 'standby'; savePages(); }
    else if (id === 'reset') { resetMockup(); return; }
    else if (id === 'help') { view = 'help'; }
    else if (id === 'info') { view = 'info'; }
    else if (id === 'exit') { view = 'standby'; }
  } else if (view === 'book') {
    if (bookIdx === book.length) { edit = { idx: book.length, isNew: true, code: '', meaning: '', field: 'code' }; }
    else { edit = { idx: bookIdx, isNew: false, code: book[bookIdx].code, meaning: book[bookIdx].meaning, field: 'meaning' }; }
    view = 'edit';
  } else if (view === 'edit') { saveEdit(); }
  else if (view === 'confirm') {
    if (confirmIdx === 0) { book.splice(edit.idx, 1); saveBook(); bookIdx = Math.min(bookIdx, book.length); if (openAppId === 'codebook' || openAppId === 'draft') renderSheet(); }
    view = 'book';
  } else if (view === 'help' || view === 'info') { view = 'menu'; }
  render();
}
function pressArrow(dir) {   // dir = -1 left (newer), +1 right (older)
  light();
  if (view === 'msg') { view = 'standby'; clearTimeout(msgTimer); render(); return; }
  if (view === 'standby') {
    if (pages.length) { view = 'read'; cur = dir > 0 ? 0 : pages.length - 1; phase = 'code'; unread = 0; }
  } else if (view === 'read') {
    unread = 0;
    const n = cur + dir;
    if (n < 0 || n >= pages.length) { view = 'standby'; }
    else { cur = n; phase = 'code'; }
  } else if (view === 'menu') { menuIdx = (menuIdx + dir + MENU.length) % MENU.length; }
  else if (view === 'book') { const n = book.length + 1; bookIdx = (bookIdx + dir + n) % n; }
  else if (view === 'confirm') { confirmIdx = 1 - confirmIdx; }
  else if (view === 'edit') {
    if (dir < 0) { view = 'book'; }                   // LEFT = cancel
    else if (!edit.isNew) { syncEditInputs(); confirmIdx = 1; view = 'confirm'; }   // RIGHT = delete
  } else if (view === 'help' || view === 'info') { view = 'menu'; }
  render();
}
function syncEditInputs() {
  const ic = $('inCode'), im = $('inMean');
  if (ic) edit.code = ic.value.trim();
  if (im) edit.meaning = im.value.trim();
}
function saveEdit() {
  syncEditInputs();
  if (!edit.code || !edit.meaning) { view = 'book'; return; }
  const dup = book.findIndex(b => b.code === edit.code);
  if (edit.isNew) {
    if (dup >= 0) book[dup].meaning = edit.meaning; else book.push({ code: edit.code, meaning: edit.meaning });
  } else {
    if (dup >= 0 && dup !== edit.idx) book.splice(dup, 1);
    const idx = book.findIndex((b, i) => i === edit.idx) >= 0 ? Math.min(edit.idx, book.length - 1) : 0;
    book[idx] = { code: edit.code, meaning: edit.meaning };
  }
  book.sort((a, b) => Number(a.code) - Number(b.code));
  saveBook();
  bookIdx = Math.max(0, book.findIndex(b => b.code === edit.code));
  view = 'book';
  if (openAppId === 'codebook' || openAppId === 'draft') renderSheet();
}
function setMode(m) {
  prefs.mode = m; savePrefs();
  document.querySelectorAll('#modeSlide button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.mode === m)));
  render();
}

// ---------- wiring ----------
function pressFx(btn) { btn.classList.add('pressed'); setTimeout(() => btn.classList.remove('pressed'), 120); }
function bind(id, fn) {
  const b = $(id);
  b.addEventListener('pointerdown', () => { unlockAudio(); });
  b.addEventListener('click', () => { unlockAudio(); pressFx(b); fn(); });
}
bind('btnRead', pressRead);
bind('btnSelect', pressSelect);
bind('btnLeft', () => pressArrow(-1));
bind('btnRight', () => pressArrow(1));
lcd.addEventListener('pointerdown', unlockAudio);
lcd.addEventListener('click', () => { unlockAudio(); light(); });
document.querySelectorAll('#modeSlide button').forEach(b => b.addEventListener('click', () => {
  unlockAudio(); setMode(b.dataset.mode); light();
  if (b.dataset.mode === 'beep') beepPattern();
  if (b.dataset.mode === 'vibrate' && navigator.vibrate) navigator.vibrate(150);
}));
$('btnNight').addEventListener('click', () => { unlockAudio(); prefs.night = !prefs.night; savePrefs(); applyNight(); if (!prefs.night) light(); });
function resetMockup() {
  book = DEFAULT_BOOK.map(x => ({ ...x })); saveBook();
  contacts = DEFAULT_CONTACTS.map(c => ({ ...c })); saveContacts();
  sent = []; saveSent();
  draft = newDraft();
  pages = []; unread = 0; view = 'standby'; demoPaused = false; scheduleDemo(); render();
  closeApp();
}
document.addEventListener('keydown', (e) => {
  if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  const map = { ArrowLeft: () => pressArrow(-1), ArrowRight: () => pressArrow(1), Enter: pressRead, ' ': pressRead, Escape: pressSelect, m: pressSelect, M: pressSelect };
  if (map[e.key]) { e.preventDefault(); unlockAudio(); map[e.key](); }
});
setInterval(() => { if (view === 'standby') render(); }, 10000);


// ================= bottom half: service apps =================
const DEFAULT_CONTACTS = [
  { id: 'c1', name: 'Mum',            number: '888-1001', tag: 'Family' },
  { id: 'c2', name: 'Dad',            number: '888-1002', tag: 'Family' },
  { id: 'c3', name: 'Sis',            number: '888-1003', tag: 'Family' },
  { id: 'c4', name: 'Trainee Alex',   number: '888-2210', tag: 'Trainee' },
  { id: 'c5', name: 'Trainee Mei',    number: '888-2211', tag: 'Trainee' },
  { id: 'c6', name: 'Fortuna (bot)',  number: '888-6000', tag: 'Bot' },
];
const TAGS = ['Family', 'Friend', 'Trainee', 'Bot', 'Business', 'Other'];
let contacts = loadContacts();
let sent = loadSent();
let openAppId = null;
let contactEdit = null;          // null | { id|null, name, number, tag }
let bookEdit = null;             // null | { idx|null, code, meaning }
function newDraft() { return { to: contacts[0] ? contacts[0].id : '', codes: '', note: '', flash: '' }; }
let draft = newDraft();

function loadContacts() {
  try { const c = JSON.parse(localStorage.getItem(LIVE ? lk(LS_CONTACTS) : LS_CONTACTS)); if (Array.isArray(c)) return c; } catch (e) {}
  return LIVE ? [] : DEFAULT_CONTACTS.map(c => ({ ...c }));   // demo numbers are fake, never used live
}
function saveContacts() { try { localStorage.setItem(LIVE ? lk(LS_CONTACTS) : LS_CONTACTS, JSON.stringify(contacts)); } catch (e) {} }
function loadSent() {
  try { const s = JSON.parse(localStorage.getItem(LIVE ? lk(LS_SENT) : LS_SENT)); if (Array.isArray(s)) return s; } catch (e) {}
  return [];
}
function saveSent() { try { localStorage.setItem(LIVE ? lk(LS_SENT) : LS_SENT, JSON.stringify(sent)); } catch (e) {} }

const ICON = {
  contacts: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.4"/><path d="M2.8 19.5c.6-3.6 3.1-5.6 6.2-5.6s5.6 2 6.2 5.6"/><circle cx="17" cy="9" r="2.6"/><path d="M16.2 14.2c2.7.1 4.6 1.9 5 4.6"/></svg>',
  draft:    '<svg viewBox="0 0 24 24"><path d="M4 5.5h16v11H9l-5 4z"/><path d="M8 9.5h8M8 12.8h5"/></svg>',
  codebook: '<svg viewBox="0 0 24 24"><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11"/><path d="M9 8h6M9 11h4"/></svg>',
  manex:    '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M12 1.8v3M12 19.2v3M1.8 12h3M19.2 12h3"/><path d="M12 12l4.5-4.5"/></svg>',
  pager:    '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5"/><rect x="6" y="8" width="12" height="5" rx="1"/><path d="M7 16h2M11 16h2M15 16h2"/></svg>',
  plus:     '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  business: '<svg viewBox="0 0 24 24"><rect x="3" y="7.5" width="18" height="12" rx="2"/><path d="M9 7.5V5.5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5.5v2M3 12.5h18"/></svg>',
  mini:     '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/></svg>',
  info:     '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><circle class="f" cx="12" cy="7.8" r="1.1"/></svg>',
};
const TILES = [
  { id: 'contacts', label: 'Contacts',       icon: 'contacts' },
  { id: 'draft',    label: 'Draft New Page', icon: 'draft' },
  { id: 'codebook', label: 'Codebook',       icon: 'codebook' },
  { id: 'manex',    label: 'Manexboard',     icon: 'manex', href: 'https://gobassky.github.io/manexboard/' },
  { id: 'me',       label: 'My pager',       icon: 'pager' },
  { id: 'business', label: 'Business',       icon: 'business', soon: true },
  { id: 'mini',     label: 'Mini app',       icon: 'mini',     soon: true },
  { id: 'info',     label: 'Info & mode',    icon: 'info' },
];
const TITLES = { me: 'My pager', contacts: 'Contacts', draft: 'Draft New Page', codebook: 'Codebook', add: 'Add service', business: 'Business', mini: 'Mini app', info: 'Info & mode' };

function buildGrid() {
  $('grid').innerHTML = TILES.map(t => {
    const cls = 'tile' + (t.soon ? ' soon' : '') + (t.id === 'manex' ? ' manex' : '');
    const inner = '<span class="ico">' + ICON[t.icon] + '</span><span class="lbl">' + esc(t.label) + '</span>';
    if (t.href) return '<a class="' + cls + '" data-tile="' + t.id + '" href="' + t.href + '" target="_blank" rel="noopener">' + inner + '</a>';
    return '<button type="button" class="' + cls + '" data-tile="' + t.id + '">' + inner + '</button>';
  }).join('');
  $('grid').querySelectorAll('button.tile').forEach(b => b.addEventListener('click', () => { unlockAudio(); openApp(b.dataset.tile); }));
}

function openApp(id) {
  openAppId = id;
  contactEdit = null; bookEdit = null;
  $('sheetTitle').textContent = TITLES[id] || id;
  $('sheet').hidden = false;
  $('home').hidden = true;
  renderSheet();
  $('sheetBody').scrollTop = 0;
}
function closeApp() {
  openAppId = null;
  $('sheet').hidden = true;
  $('home').hidden = false;
}
function refreshInfoSheet() { if (openAppId === 'info') renderSheet(); }

function renderSheet() {
  const body = $('sheetBody');
  if (!openAppId) return;
  if (openAppId === 'contacts') body.innerHTML = contactsHtml();
  else if (openAppId === 'draft') { if (!contacts.some(c => c.id === draft.to)) draft.to = contacts[0] ? contacts[0].id : ''; body.innerHTML = draftHtml(); }
  else if (openAppId === 'codebook') body.innerHTML = codebookHtml();
  else if (openAppId === 'info') body.innerHTML = infoHtml();
  else if (openAppId === 'me') body.innerHTML = meHtml();
  else body.innerHTML = soonHtml(openAppId);
  wireSheet(body);
}

// ---------- contacts ----------
function initials(n) { return n.replace(/\(.*?\)/g, '').trim().split(/\s+/).map(w => w[0] || '').join('').slice(0, 2).toUpperCase() || '?'; }
function contactFormHtml(c, title) {
  return '<form class="form" id="contactForm" autocomplete="off"><div style="font-size:13px;color:#e3e5e9">' + title + '</div>' +
    '<label>Name<input id="cfName" maxlength="24" value="' + esc(c.name) + '"></label>' +
    '<div class="frow"><label>Pager number<input id="cfNum" maxlength="12" inputmode="tel" placeholder="888-1234" value="' + esc(c.number) + '"></label>' +
    '<label>Tag<select id="cfTag">' + TAGS.map(t => '<option' + (t === c.tag ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></label></div>' +
    '<div class="err" id="cfErr"></div>' +
    '<div class="fbtns"><button type="button" class="btn" id="cfCancel">Cancel</button><button type="submit" class="btn primary">Save</button></div></form>';
}
function contactsHtml() {
  let h = '';
  if (contactEdit) h += contactFormHtml(contactEdit, contactEdit.id ? 'Edit contact' : 'New contact');
  else h += '<div class="demobtns" style="margin-top:0"><button type="button" class="btn primary" id="cAdd">+ Add contact</button></div>';
  if (!contacts.length) h += '<p class="note">No contacts yet.</p>';
  h += contacts.map(c => '<div class="crow" data-id="' + esc(c.id) + '"><div class="av' + (c.tag === 'Bot' ? ' bot' : '') + '">' + esc(initials(c.name)) + '</div>' +
    '<div class="ci"><div class="cn">' + esc(c.name) + '<span class="tag">' + esc(c.tag) + '</span></div><div class="cnum">' + esc(c.number) + '</div></div>' +
    '<div class="acts"><button type="button" class="btn small" data-act="page" title="Draft a page to this contact">Page</button>' +
    '<button type="button" class="btn small" data-act="edit">Edit</button>' +
    '<button type="button" class="btn small danger" data-act="del" aria-label="Delete ' + esc(c.name) + '">&#10005;</button></div></div>').join('');
  h += '<p class="note small">' + (LIVE ? 'Real Hupage pager numbers. People who page you are added here automatically. Saved in this browser.' : 'Demo contacts, saved only in this browser.') + '</p>';
  return h;
}

// ---------- draft new page ----------
function draftText() {
  const t = (draft.codes + (draft.note ? ' ' + draft.note : '')).trim().replace(/\s+/g, ' ');
  return t.slice(0, PAGE_LIMIT);
}
function draftRaw() { return (draft.codes + (draft.note ? ' ' + draft.note : '')).trim().replace(/\s+/g, ' '); }
function previewHtml() {
  const c = contacts.find(x => x.id === draft.to);
  const t = draftText();
  return '<div class="preview" id="draftPreview"><div class="pv-st"><span>&#9993; PAGE</span><span>01</span></div>' +
    '<div class="pv-big" id="pvBig">' + (t ? esc(t) : '<span style="opacity:.35">_</span>') + '</div>' +
    '<div class="pv-from">TO ' + esc(c ? c.name.toUpperCase() + ' ' + c.number : '-') + '</div></div>';
}
function draftHtml() {
  const raw = draftRaw();
  let h = '<div class="draft"><div class="draft-top">';
  h += '<div class="torow"><label for="dTo">To</label><select id="dTo">' +
    (contacts.length ? contacts.map(c => '<option value="' + esc(c.id) + '"' + (c.id === draft.to ? ' selected' : '') + '>' + esc(c.name) + ' &middot; ' + esc(c.number) + '</option>').join('')
                     : '<option value="">(no contacts - add one in Contacts)</option>') + '</select></div>';
  h += previewHtml();
  h += '<div class="cnt note small" id="dCount" style="text-align:right">' + raw.length + '/' + PAGE_LIMIT + ' characters' + (raw.length > PAGE_LIMIT ? ' - trimmed to ' + PAGE_LIMIT : '') + '</div></div>';
  h += '<div class="chips" id="dChips">' + book.map(b => '<button type="button" class="chip" data-code="' + esc(b.code) + '"><b>' + esc(b.code) + '</b>' + esc(b.meaning) + '</button>').join('') + '</div>';
  const keys = ['1','2','3','4','5','6','7','8','9','SPC','0','DEL'];
  h += '<div class="keypad" id="dPad">' + keys.map(k => '<button type="button" data-k="' + k + '"' + (k === 'SPC' || k === 'DEL' ? ' class="fn"' : '') + '>' + (k === 'SPC' ? 'SPACE' : k === 'DEL' ? '&#9003; DEL' : k) + '</button>').join('') +
       '<button type="button" class="fn" data-k="^">&#9650; UP ^</button><button type="button" class="fn" data-k="v">&#9660; DOWN v</button><button type="button" class="fn" data-k="CLR">CLEAR</button></div>';
  h += '<div class="msgrow"><input id="dNote" maxlength="' + PAGE_LIMIT + '" placeholder="Optional short text, e.g. CALL ME" value="' + esc(draft.note) + '"><div class="cnt">Short text is added after the codes.</div></div>';
  h += '<div class="sendrow"><button type="button" class="btn" id="dClear">Clear</button><button type="button" class="btn primary" id="dSend"' + (draftText() && draft.to ? '' : ' disabled') + '>Send</button></div>';
  h += '<div class="flash-ok' + (draft.failed ? ' bad' : '') + '" id="dFlash">' + esc(draft.flash) + '</div>';
  h += '<p class="note small">' + (LIVE ? (acct ? 'Live: Send goes through the Hupage server to that pager number. A page must start with a number code.' : 'Set up your pager number in My pager before sending.') : 'Loopback demo: Send delivers this page to your own pager above. Switch to live mode in Info & mode to page real people.') + '</p>';
  h += '<h3>Sent</h3><div class="sent" id="dSent">' + (sent.length ? sent.map(s => '<div class="srow"><span class="t">' + esc(s.text) + '</span><span class="to">to ' + esc(s.to) + '</span><span class="tm">' + esc(s.time) + '</span></div>').join('') : '<p class="note small">Nothing sent yet.</p>') + '</div>';
  h += '</div>';
  return h;
}
function refreshDraftLive() {
  const pv = $('draftPreview'); if (!pv) return;
  pv.outerHTML = previewHtml();
  const raw = draftRaw();
  $('dCount').textContent = raw.length + '/' + PAGE_LIMIT + ' characters' + (raw.length > PAGE_LIMIT ? ' - trimmed to ' + PAGE_LIMIT : '');
  $('dSend').disabled = !(draftText() && draft.to);
}
function sendDraft() {
  const text = draftText();
  const c = contacts.find(x => x.id === draft.to);
  if (!text || !c) return;
  if (LIVE) {
    if (!acct) { openApp('me'); return; }
    const code = draft.codes.trim().replace(/\s+/g, ' ').slice(0, PAGE_LIMIT);
    const note = draft.note.trim().slice(0, Math.max(0, PAGE_LIMIT - code.length - 1));
    if (!/^\d/.test(code)) { draft.flash = 'Start the page with a number code.'; draft.failed = true; renderSheet(); return; }
    draft.flash = 'Sending...'; draft.failed = false; renderSheet();
    sendLive(c, code, note);
    return;
  }
  const now = new Date();
  sent.unshift({ text, to: c.name, number: c.number, time: fmtTime(now) });
  if (sent.length > 10) sent.length = 10;
  saveSent();
  draft.codes = ''; draft.note = '';
  draft.flash = 'Sent to ' + c.name + ' (loopback: shown on your pager above).';
  renderSheet();
  receivePage({ text, from: 'ME > ' + c.name.toUpperCase().slice(0, 12), at: now });
}

// ---------- codebook app ----------
function codebookHtml() {
  let h = '';
  if (bookEdit) {
    h += '<form class="form" id="bookForm" autocomplete="off"><div style="font-size:13px;color:#e3e5e9">' + (bookEdit.idx === null ? 'New code' : 'Edit code ' + esc(book[bookEdit.idx].code)) + '</div>' +
      '<div class="frow"><label style="flex:.5">Code<input id="bfCode" maxlength="3" inputmode="numeric" value="' + esc(bookEdit.code) + '"></label>' +
      '<label>Meaning<input id="bfMean" maxlength="24" value="' + esc(bookEdit.meaning) + '"></label></div>' +
      '<div class="err" id="bfErr"></div><div class="fbtns"><button type="button" class="btn" id="bfCancel">Cancel</button><button type="submit" class="btn primary">Save</button></div></form>';
  } else {
    h += '<div class="demobtns" style="margin-top:0"><button type="button" class="btn primary" id="bAdd">+ Add code</button></div>';
  }
  h += book.map((b, i) => '<div class="bk" data-i="' + i + '"><span class="code">' + esc(b.code) + '</span><span class="mean">' + esc(b.meaning) + '</span>' +
    '<span class="acts"><button type="button" class="btn small" data-act="edit">Edit</button><button type="button" class="btn small danger" data-act="del" aria-label="Delete code ' + esc(b.code) + '">&#10005;</button></span></div>').join('');
  h += '<p class="note small">Same codebook as the pager\'s SELECT menu. The first word of a page is looked up here when you press READ to decode.</p>';
  return h;
}

// ---------- info / placeholders ----------
function infoHtml() {
  let h = '<h3>Mode</h3>';
  if (LIVE) {
    h += '<p class="note"><b>Live mode.</b> Pages go through the Hupage server to real pager numbers' + (acct ? '. Your pager number is <b>' + esc(acct.display) + '</b>.' : '. Set up your number in My pager.') + '</p>' +
      '<div class="demobtns"><button type="button" class="btn" id="iToDemo">Switch to demo mode</button></div>' +
      '<p class="note small">Server: ' + esc(API_BASE.replace(/^https?:\/\//, '')) + '</p>';
  } else {
    h += '<p class="note">Hupage ' + VERSION + ' in demo mode. <b>Mockup with demo data only.</b> No server: nothing is really sent or received. Contacts, codebook and sent pages are saved only in this browser.</p>' +
      (API_READY ? '<div class="demobtns"><button type="button" class="btn primary" id="iToLive">Switch to live mode</button></div>'
                 : '<p class="note small">Live mode turns on once the Hupage server address is set in config.js.</p>') +
      '<h3>Demo controls</h3><div class="demobtns">' +
      '<button type="button" class="btn" id="iPageNow">Page me now</button>' +
      '<button type="button" class="btn" id="iDemo" aria-pressed="' + demoPaused + '">' + (demoPaused ? 'Resume demo' : 'Pause demo') + '</button>' +
      '<button type="button" class="btn danger" id="iReset">Reset mockup</button></div>' +
      '<p class="note small" id="iDemoNote">' + (demoPaused ? 'Demo feed paused.' : 'Demo feed: a fake trading page from Fortuna every 15\u201330 s.') + '</p>';
  }
  h += '<h3>Layout</h3><ul class="infolist"><li>Top half: the pager. READ shows pages and decodes them, SELECT opens the pager menu (codebook, alert mode, info).</li>' +
    '<li>Bottom half: service apps. Later these can be third-party or business services, or your own apps like Manexboard.</li></ul>';
  return h;
}

function soonHtml(id) {
  const t = TILES.find(x => x.id === id);
  return '<div class="soonbox"><div class="big">' + esc(t ? t.label : 'Service') + '</div><p>Future service slot &middot; coming soon.</p>' +
    '<p>This space is reserved for another service: a third-party or business (B2B) app, or one of your own apps. It does not have to be related to the pager.</p></div>';
}

// ---------- sheet events ----------
function wireSheet(body) {
  const on = (sel, ev, fn) => { const el = body.querySelector(sel); if (el) el.addEventListener(ev, fn); };
  if (openAppId === 'contacts') {
    on('#cAdd', 'click', () => { contactEdit = { id: null, name: '', number: '888-', tag: 'Friend' }; renderSheet(); body.querySelector('#cfName').focus({ preventScroll: true }); });
    on('#cfCancel', 'click', () => { contactEdit = null; renderSheet(); });
    on('#contactForm', 'submit', (e) => {
      e.preventDefault();
      const name = body.querySelector('#cfName').value.trim();
      let number = body.querySelector('#cfNum').value.trim();
      const tag = body.querySelector('#cfTag').value;
      if (!name) { body.querySelector('#cfErr').textContent = 'Please enter a name.'; return; }
      if (LIVE ? !/^\d{3}-?\d{4}$/.test(number) : !/^[\d\-]{3,12}$/.test(number)) { body.querySelector('#cfErr').textContent = LIVE ? 'Pager number: 7 digits, e.g. 888-1234.' : 'Pager number: digits and dashes, e.g. 888-1234.'; return; }
      if (LIVE) number = fmtNum(number);
      if (contactEdit.id) { const c = contacts.find(x => x.id === contactEdit.id); if (c) Object.assign(c, { name, number, tag }); }
      else contacts.push({ id: 'c' + Date.now().toString(36), name, number, tag });
      saveContacts(); contactEdit = null; renderSheet();
    });
    body.querySelectorAll('.crow').forEach(row => row.querySelectorAll('button[data-act]').forEach(btn => btn.addEventListener('click', () => {
      const c = contacts.find(x => x.id === row.dataset.id); if (!c) return;
      const act = btn.dataset.act;
      if (act === 'edit') { contactEdit = { ...c }; renderSheet(); }
      else if (act === 'del') { if (confirm('Delete ' + c.name + '?')) { contacts = contacts.filter(x => x.id !== c.id); saveContacts(); if (draft.to === c.id) draft.to = contacts[0] ? contacts[0].id : ''; renderSheet(); } }
      else if (act === 'page') { draft.to = c.id; draft.flash = ''; openApp('draft'); }
    })));
  } else if (openAppId === 'draft') {
    on('#dTo', 'change', (e) => { draft.to = e.target.value; refreshDraftLive(); });
    body.querySelectorAll('#dChips .chip').forEach(ch => ch.addEventListener('click', () => {
      draft.codes = (draft.codes ? draft.codes.replace(/\s+$/, '') + ' ' : '') + ch.dataset.code;
      draft.flash = ''; refreshDraftLive();
    }));
    body.querySelectorAll('#dPad button').forEach(k => k.addEventListener('click', () => {
      const v = k.dataset.k;
      if (v === 'DEL') draft.codes = draft.codes.slice(0, -1);
      else if (v === 'CLR') { draft.codes = ''; draft.note = ''; const n = $('dNote'); if (n) n.value = ''; }
      else if (v === 'SPC') { if (draft.codes && !/\s$/.test(draft.codes)) draft.codes += ' '; }
      else draft.codes += v;
      draft.flash = ''; refreshDraftLive();
    }));
    on('#dNote', 'input', (e) => { draft.note = e.target.value.toUpperCase().replace(/[^\x20-\x7e]/g, ''); e.target.value = draft.note; draft.flash = ''; refreshDraftLive(); });
    on('#dClear', 'click', () => { draft.codes = ''; draft.note = ''; draft.flash = ''; renderSheet(); });
    on('#dSend', 'click', sendDraft);
    on('#dClear', 'click', () => { draft.failed = false; });
  } else if (openAppId === 'codebook') {
    on('#bAdd', 'click', () => { bookEdit = { idx: null, code: '', meaning: '' }; renderSheet(); body.querySelector('#bfCode').focus({ preventScroll: true }); });
    on('#bfCancel', 'click', () => { bookEdit = null; renderSheet(); });
    on('#bookForm', 'submit', (e) => {
      e.preventDefault();
      const code = body.querySelector('#bfCode').value.replace(/\D/g, '');
      const meaning = body.querySelector('#bfMean').value.trim();
      if (!code || !meaning) { body.querySelector('#bfErr').textContent = 'Enter a numeric code and a meaning.'; return; }
      const dup = book.findIndex(b => b.code === code);
      if (bookEdit.idx === null) { if (dup >= 0) book[dup].meaning = meaning; else book.push({ code, meaning }); }
      else {
        const target = book[bookEdit.idx];
        if (dup >= 0 && book[dup] !== target) book.splice(dup, 1);
        const i = book.indexOf(target);
        if (i >= 0) book[i] = { code, meaning }; else book.push({ code, meaning });
      }
      book.sort((a, b) => Number(a.code) - Number(b.code));
      saveBook(); bookEdit = null; renderSheet(); render();
    });
    body.querySelectorAll('.bk').forEach(row => row.querySelectorAll('button[data-act]').forEach(btn => btn.addEventListener('click', () => {
      const i = Number(row.dataset.i);
      if (btn.dataset.act === 'edit') { bookEdit = { idx: i, code: book[i].code, meaning: book[i].meaning }; renderSheet(); }
      else if (confirm('Delete code ' + book[i].code + '?')) { book.splice(i, 1); saveBook(); renderSheet(); render(); }
    })));
  } else if (openAppId === 'me') {
    wireMe(body, on);
  } else if (openAppId === 'info') {
    on('#iToDemo', 'click', () => { prefs.live = false; savePrefs(); location.reload(); });
    on('#iToLive', 'click', () => { prefs.live = true; savePrefs(); location.reload(); });
    on('#iPageNow', 'click', () => { unlockAudio(); receivePage(); });
    on('#iDemo', 'click', () => { demoPaused = !demoPaused; scheduleDemo(); renderSheet(); });
    on('#iReset', 'click', () => { if (confirm('Reset the mockup to demo defaults?')) resetMockup(); });
  }
}

$('sheetBack').addEventListener('click', closeApp);
buildGrid();

// ================= live mode: Hupage API (Cloudflare Worker) =================
function loadAcct() { if (!LIVE) return null; try { const a = JSON.parse(localStorage.getItem(lk(LS_ACCT))); if (a && a.secret && a.number) return a; } catch (e) {} return null; }
function saveAcct() { try { if (acct) localStorage.setItem(lk(LS_ACCT), JSON.stringify(acct)); else localStorage.removeItem(lk(LS_ACCT)); } catch (e) {} }
function savePages() { if (!LIVE) return; try { localStorage.setItem(lk(LS_PAGES_LIVE), JSON.stringify(pages.map(p => ({ ...p, at: +p.at })))); } catch (e) {} }
function loadPages() { try { const a = JSON.parse(localStorage.getItem(lk(LS_PAGES_LIVE))); if (Array.isArray(a)) return a.map(p => ({ ...p, at: new Date(p.at) })); } catch (e) {} return []; }
function saveLastId() { try { localStorage.setItem(lk(LS_LASTID), String(lastId)); } catch (e) {} }
function fmtNum(n) { const d = String(n).replace(/\D/g, ''); return d.length === 7 ? d.slice(0, 3) + '-' + d.slice(3) : String(n); }
const digits = (n) => String(n || '').replace(/\D/g, '');

let acct = loadAcct();
let lastId = LIVE ? Number(localStorage.getItem(lk(LS_LASTID)) || 0) : 0;
let pushState = { subscribed: false, busy: false, err: '' };
let setupErr = '', setupBusy = false, restoreMode = false, meFlash = '', setupName = '', setupInvite = '';
let syncing = false, syncAgain = false, openWanted = null;

async function api(method, path, body, useAuth = true) {
  const headers = {};
  if (useAuth && acct && acct.secret) headers.Authorization = 'Bearer ' + acct.secret;
  if (body !== undefined && body !== null) headers['Content-Type'] = 'application/json';
  let res;
  try { res = await fetch(API_BASE + path, { method, headers, body: body == null ? undefined : JSON.stringify(body), cache: 'no-store' }); }
  catch (e) { const err = new Error('No connection to the Hupage server.'); err.status = 0; throw err; }
  let data = {};
  try { data = await res.json(); } catch (e) {}
  if (!res.ok) { const err = new Error(data.message || ('Server error ' + res.status)); err.status = res.status; err.code = data.error; throw err; }
  return data;
}

function lcdMsg(label, title, line, ms = 4000, hint = '') {
  msg = { label, title, line, hint }; view = 'msg'; light(ms + 500);
  clearTimeout(msgTimer);
  msgTimer = setTimeout(() => { if (view === 'msg') { view = 'standby'; render(); } }, ms);
  render();
}
function updateMyNo() {
  const el = $('myNo'); if (!el) return;
  el.textContent = LIVE ? (acct ? 'MY PAGER NO. ' + acct.display : 'TAP MY PAGER TO SET UP') : 'DEMO PAGER NO. 888-0001';
}
function updateBadge() {
  try {
    if (!LIVE || !navigator.setAppBadge) return;
    if (unread > 0) navigator.setAppBadge(unread); else navigator.clearAppBadge();
  } catch (e) {}
}
function clearNotifications() {
  if (!LIVE || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.getRegistration().then(r => r && r.getNotifications ? r.getNotifications() : []).then(ns => ns.forEach(n => n.close())).catch(() => {});
}

// ---------- receiving ----------
function toLocalPage(sp) {
  return { id: sp.id, code: sp.code, note: sp.text || '', text: sp.code + (sp.text ? ' ' + sp.text : ''),
           from: (sp.fromName || 'PAGER').toUpperCase().slice(0, 12), fromNum: sp.fromDisplay, at: new Date(sp.at), acked: !!sp.read };
}
function ensureContact(sp) {
  if (contacts.some(c => digits(c.number) === sp.from)) return;
  contacts.push({ id: 'c' + Date.now().toString(36) + sp.id, name: (sp.fromName || sp.fromDisplay).slice(0, 24), number: sp.fromDisplay, tag: 'Other' });
  saveContacts();
  if (openAppId === 'contacts') renderSheet();
}
async function syncInbox(quietAll = false) {
  if (!LIVE || !acct) return;
  if (syncing) { syncAgain = true; return; }
  syncing = true;
  try {
    for (let guard = 0; guard < 10; guard++) {
      const d = await api('GET', '/inbox?since=' + lastId);
      const fresh = (d.pages || []).filter(p => p.id > lastId);
      fresh.forEach((sp, i) => {
        lastId = Math.max(lastId, sp.id);
        if (pages.some(x => x.id === sp.id)) return;
        ensureContact(sp);
        const lp = toLocalPage(sp);
        if (quietAll && sp.read) lp.seen = true;
        receivePage(lp, { quiet: quietAll || i < fresh.length - 1 });
      });
      saveLastId();
      if (!d.more) break;
    }
  } catch (e) {
    if (e.status === 401) lcdMsg('ERROR', 'ACCOUNT ERROR', 'KEY NOT ACCEPTED', 6000, 'SEE MY PAGER');
  } finally { syncing = false; }
  if (syncAgain) { syncAgain = false; return syncInbox(); }
  if (openWanted) {
    const i = pages.findIndex(p => p.id === openWanted);
    openWanted = null;
    if (i >= 0) { view = 'read'; cur = i; phase = 'code'; unread = 0; light(5000); render(); }
  }
  if (document.visibilityState === 'visible' && unread === 0) clearNotifications();
}
let ackQueue = new Set(), ackTimer = null;
function ackRead(p) {
  p.acked = true; savePages();
  ackQueue.add(p.id);
  clearTimeout(ackTimer);
  ackTimer = setTimeout(async () => {
    const ids = [...ackQueue]; ackQueue.clear();
    if (ids.length) { try { await api('POST', '/read', { ids }); } catch (e) { pages.forEach(x => { if (ids.includes(x.id)) x.acked = false; }); savePages(); } }
  }, 800);
}

// ---------- sending ----------
const FAIL = { 0: 'NO CONNECTION', 400: 'INVALID PAGE', 401: 'ACCOUNT ERROR', 404: 'UNKNOWN NUMBER', 429: 'TOO MANY - WAIT' };
async function sendLive(c, code, note) {
  lcdMsg('SEND', 'SENDING...', 'TO ' + fmtNum(c.number), 15000);
  try {
    const r = await api('POST', '/page', { to: c.number, code, text: note });
    sent.unshift({ text: code + (note ? ' ' + note : ''), to: c.name, number: r.toDisplay, time: fmtTime(new Date()), id: r.id });
    if (sent.length > 10) sent.length = 10;
    saveSent();
    draft.codes = ''; draft.note = ''; draft.failed = false;
    draft.flash = 'Sent to ' + c.name + ' (' + r.toDisplay + ').' + (r.push && r.push.devices ? '' : ' Their phone has no notifications on yet, so they will see it when they open Hupage.');
    lcdMsg('SENT', 'SENT \u2713', 'TO ' + r.toDisplay, 3500);
    if (r.to === acct.number) setTimeout(syncInbox, 300);
  } catch (e) {
    draft.failed = true;
    draft.flash = 'Not sent: ' + e.message;
    lcdMsg('ERROR', 'SEND FAILED', FAIL[e.status] || 'SERVER ERROR', 5000);
  }
  if (openAppId === 'draft') renderSheet();
}
async function sendTestToSelf() {
  if (!LIVE || !acct) { openApp('me'); return; }
  meFlash = 'Sending a test page to yourself...'; if (openAppId === 'me') renderSheet();
  lcdMsg('SEND', 'TEST PAGE...', 'TO ' + acct.display, 15000);
  try {
    const r = await api('POST', '/page', { to: acct.number, code: '0', text: 'TEST' });
    meFlash = 'Test page sent' + (r.push && r.push.pushed ? ' and pushed to ' + r.push.pushed + ' device' + (r.push.pushed > 1 ? 's' : '') + '.' : '. No phone has notifications on yet.');
    view = 'standby'; clearTimeout(msgTimer);
    setTimeout(syncInbox, 300);
  } catch (e) {
    meFlash = 'Test failed: ' + e.message;
    lcdMsg('ERROR', 'TEST FAILED', FAIL[e.status] || 'SERVER ERROR', 5000);
  }
  if (openAppId === 'me') renderSheet();
}

// ---------- setup: account + notifications ----------
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.navigator.standalone === true || !!(window.matchMedia && matchMedia('(display-mode: standalone)').matches);
function pushSupport() {
  if (isIOS() && !isStandalone()) return 'ios-install';          // iOS web push only works for Home Screen apps (iOS 16.4+)
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  return Notification.permission;                                  // default | granted | denied
}
function b64uToU8(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, ch => ch.charCodeAt(0));
}
async function subscribePush() {
  const reg = await navigator.serviceWorker.ready;
  const { key } = await api('GET', '/vapid-public-key', null, false);
  const appKey = b64uToU8(key);
  let sub = await reg.pushManager.getSubscription();
  if (sub && sub.options && sub.options.applicationServerKey) {
    const cur = new Uint8Array(sub.options.applicationServerKey);
    if (cur.length !== appKey.length || cur.some((v, i) => v !== appKey[i])) { await sub.unsubscribe(); sub = null; }
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey });
  await api('POST', '/subscribe', { subscription: sub.toJSON() });
  pushState.subscribed = true;
}
async function enablePush() {
  pushState.err = ''; pushState.busy = true;
  let perm;
  try { perm = await Notification.requestPermission(); } catch (e) { perm = 'default'; }   // must run straight from the tap (iOS)
  renderSheet();
  try {
    if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Notifications were blocked.' : 'Notifications were not allowed.');
    await subscribePush();
    lcdMsg('SETUP', 'NOTIFICATIONS ON', 'READY FOR PAGES', 4000);
  } catch (e) { pushState.err = e.message || String(e); }
  pushState.busy = false;
  if (openAppId === 'me') renderSheet();
}
async function doRegister(name, invite) {
  setupBusy = true; setupErr = ''; renderSheet();
  try {
    const r = await api('POST', '/register', { name, invite }, false);
    acct = { number: r.number, display: r.display, name: r.name, secret: r.secret };
    saveAcct(); lastId = 0; saveLastId(); updateMyNo();
    lcdMsg('SETUP', 'YOUR PAGER NO.', r.display, 9000, 'NEXT: NOTIFICATIONS');
  } catch (e) {
    setupErr = e.status === 403 ? 'That invite code is not right.' : e.message;
  }
  setupBusy = false;
  if (openAppId === 'me') renderSheet();
}
async function doRestore(key) {
  setupBusy = true; setupErr = ''; renderSheet();
  acct = { secret: key };
  try {
    const r = await api('GET', '/me');
    acct = { number: r.number, display: r.display, name: r.name, secret: key };
    saveAcct(); updateMyNo(); restoreMode = false;
    lcdMsg('SETUP', 'YOUR PAGER NO.', r.display, 6000, 'RESTORED ON THIS PHONE');
    syncInbox(true);
  } catch (e) {
    acct = null;
    setupErr = e.status === 401 ? 'That device key was not accepted.' : e.message;
  }
  setupBusy = false;
  if (openAppId === 'me') renderSheet();
}
function notifHtml() {
  const s = pushSupport();
  if (s === 'ios-install') return '<div class="steps"><b>Add to Home Screen first.</b> On iPhone, pager alerts only work when Hupage is installed: tap <b>Share</b> <span class="shareic" aria-hidden="true">&#x2191;&#xFE0E;</span> at the bottom of Safari, choose <b>Add to Home Screen</b>, then open Hupage from its new Home Screen icon and come back here. Needs iOS 16.4 or newer.</div>';
  if (s === 'unsupported') return '<p class="note">This browser can\'t show pager notifications. Pages still arrive whenever Hupage is open.</p>';
  if (s === 'denied') return '<p class="note">Notifications are blocked for Hupage. Turn them on in your phone\'s Settings &gt; Notifications (iPhone) or the site settings in Chrome (Android), then come back here.</p>';
  if (s === 'granted' && pushState.subscribed) return '<p class="okline">Notifications are ON for this phone &#10003;</p>';
  return '<div class="demobtns"><button type="button" class="btn primary" id="meAllow"' + (pushState.busy ? ' disabled' : '') + '>' + (pushState.busy ? 'Turning on...' : 'Allow notifications') + '</button></div>' +
    '<p class="note small">So pages buzz this phone even when Hupage is closed.</p>' + (pushState.err ? '<div class="err">' + esc(pushState.err) + '</div>' : '');
}
function meHtml() {
  if (!LIVE) return '<p class="note">You are in <b>demo mode</b>, so there is no real pager number. ' + (API_READY ? 'Switch to live mode in Info &amp; mode to get one.' : 'Live mode turns on once the Hupage server is set up.') + '</p>';
  if (!acct) {
    if (restoreMode) return '<form class="form" id="restoreForm" autocomplete="off"><div style="font-size:13px;color:#e3e5e9">Use my existing pager number</div>' +
      '<label>Device key<input id="rfKey" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="hp_..."></label>' +
      '<div class="err" id="rfErr">' + esc(setupErr) + '</div>' +
      '<div class="fbtns"><button type="button" class="btn" id="rfBack">Back</button><button type="submit" class="btn primary"' + (setupBusy ? ' disabled' : '') + '>Restore</button></div></form>' +
      '<p class="note small">The device key is shown in My pager on the phone that already has the number.</p>';
    return '<h3>Step 1 &middot; Your pager number</h3>' +
      '<form class="form" id="setupForm" autocomplete="off">' +
      '<label>Your name (shown to people you page)<input id="sfName" maxlength="24" placeholder="e.g. Hui" autocomplete="off" value="' + esc(setupName) + '"></label>' +
      '<label>Invite code<input id="sfInvite" maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="HP-XXXXX-XXXXX" value="' + esc(setupInvite) + '"></label>' +
      '<div class="err" id="sfErr">' + esc(setupErr) + '</div>' +
      '<div class="fbtns"><button type="submit" class="btn primary" id="sfGo"' + (setupBusy ? ' disabled' : '') + '>' + (setupBusy ? 'Getting number...' : 'Get my pager number') + '</button></div></form>' +
      '<p class="note small"><button type="button" class="linkbtn" id="sfRestore">I already have a pager number</button></p>' +
      '<h3>Step 2 &middot; Notifications</h3><p class="note small">Comes next, after you have a number.</p>';
  }
  return '<div class="mynum"><div class="lbl">YOUR PAGER NO.</div><div class="num" id="meNum">' + esc(acct.display) + '</div><div class="nm">' + esc(acct.name) + '</div></div>' +
    '<div class="demobtns"><button type="button" class="btn" id="meShare">Copy my number</button><button type="button" class="btn" id="meTest">Send a test page to myself</button></div>' +
    '<div class="flash-ok" id="meFlash">' + esc(meFlash) + '</div>' +
    '<h3>Step 2 &middot; Notifications</h3>' + notifHtml() +
    '<h3>This phone</h3>' +
    '<p class="note small">Your device key keeps this pager number on this phone. Copy it to use the same number on another phone or in your own scripts (like the trading bot). Anyone with the key can page as you and read your pages, so keep it private.</p>' +
    '<div class="demobtns"><button type="button" class="btn small" id="meKey">Copy device key</button><button type="button" class="btn small danger" id="meOut">Remove pager from this phone</button></div>';
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch (e) { window.prompt('Copy this:', t); return false; }
}
function wireMe(body, on) {
  on('#setupForm', 'submit', (e) => {
    e.preventDefault();
    const name = body.querySelector('#sfName').value.trim(), invite = body.querySelector('#sfInvite').value.trim();
    setupName = name; setupInvite = invite;
    if (!name) { body.querySelector('#sfErr').textContent = 'Please enter your name.'; return; }
    if (!invite) { body.querySelector('#sfErr').textContent = 'Please enter the invite code.'; return; }
    doRegister(name, invite);
  });
  on('#sfRestore', 'click', () => { restoreMode = true; setupErr = ''; renderSheet(); });
  on('#rfBack', 'click', () => { restoreMode = false; setupErr = ''; renderSheet(); });
  on('#restoreForm', 'submit', (e) => { e.preventDefault(); const k = body.querySelector('#rfKey').value.trim(); if (k) doRestore(k); });
  on('#meAllow', 'click', () => { unlockAudio(); enablePush(); });
  on('#meTest', 'click', () => { unlockAudio(); sendTestToSelf(); });
  on('#meShare', 'click', async () => { await copyText(acct.display); meFlash = 'Number ' + acct.display + ' copied.'; renderSheet(); });
  on('#meKey', 'click', async () => { await copyText(acct.secret); meFlash = 'Device key copied. Keep it private.'; renderSheet(); });
  on('#meOut', 'click', async () => {
    if (!confirm('Remove pager ' + acct.display + ' from this phone? Without the device key you cannot get this number back.')) return;
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg && await reg.pushManager.getSubscription();
      if (sub) { await api('POST', '/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
    } catch (e) {}
    acct = null; saveAcct();
    pages = []; savePages(); lastId = 0; saveLastId();
    location.reload();
  });
}

function liveStart() {
  updateMyNo();
  if (!LIVE) return;
  const q = new URLSearchParams(location.search);
  if (q.get('page')) { openWanted = Number(q.get('page')) || null; }
  if (q.has('page') || q.has('api')) history.replaceState(null, '', location.pathname);
  if (!acct) { openApp('me'); render(); return; }
  if (pushSupport() === 'granted') subscribePush().catch(() => {});   // keep the server's copy of this phone's push address fresh
  syncInbox();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { syncInbox(); if (view === 'read') render(); } });
window.addEventListener('focus', () => syncInbox());
setInterval(() => { if (document.visibilityState === 'visible') syncInbox(); }, POLL_MS);

// start: seed two pages so the screen isn't empty, without alerting (demo mode)
(function seed() {
  if (LIVE) { pages = loadPages(); unread = pages.filter(p => !p.seen).length; demoPaused = true; return; }
  const now = Date.now();
  const a = makePage(), b = { text: '0 OK ' + rnd(5980, 6020).toFixed(2), from: 'FORTUNA', at: new Date(now - 60000) };
  a.at = new Date(now - 5000);
  pages = [a, b]; unread = 0;
})();
applyNight();
setMode(prefs.mode);
scheduleDemo();
render();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  navigator.serviceWorker.addEventListener('message', (e) => {
    const d = e.data || {};
    if (d.type === 'page') syncInbox();
    if (d.type === 'open') { openWanted = Number(d.id) || null; syncInbox(); }
  });
}
liveStart();

// expose a tiny hook for automated tests
window.hupage = { receivePage, syncNow: () => syncInbox(), version: VERSION, live: LIVE, apiBase: API_BASE, state: () => ({ live: LIVE, account: acct ? { number: acct.number, display: acct.display, name: acct.name } : null, lastId, msg: msg ? { ...msg } : null, push: { ...pushState }, view, cur, phase, pages: pages.length, unread, mode: prefs.mode, demoPaused, app: openAppId, book: book.map(b => ({ ...b })), contacts: contacts.map(c => ({ ...c })), sent: sent.map(x => ({ ...x })), newest: pages[0] ? { ...pages[0] } : null }) };
})();
