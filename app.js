/* Hupage mockup: fake data, no server. Everything stays in this browser (localStorage). */
(() => {
'use strict';

const MAX_SLOTS = 20;
const PAGE_LIMIT = 20;          // characters per page, like a short coded pager message
const LS_BOOK = 'hupage.codebook.v1';
const LS_PREFS = 'hupage.prefs.v1';
const LS_CONTACTS = 'hupage.contacts.v1';
const LS_SENT = 'hupage.sent.v1';
const VERSION = 'v2';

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
  { id: 'demo',  label: () => 'DEMO FEED: ' + (demoPaused ? 'PAUSED' : 'ON') },
  { id: 'page',  label: () => 'PAGE ME NOW' },
  { id: 'clear', label: () => 'CLEAR PAGES' },
  { id: 'reset', label: () => 'RESET MOCKUP' },
  { id: 'help',  label: () => 'HOW TO USE' },
  { id: 'info',  label: () => 'ABOUT / INFO' },
  { id: 'exit',  label: () => 'EXIT MENU' },
];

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
function receivePage(p) {
  p = p || makePage();
  pages.unshift(p);
  if (pages.length > MAX_SLOTS) pages.length = MAX_SLOTS;
  unread++;
  alertUser();
  light(5000);
  if (view === 'read' && cur < pages.length - 1) cur++;   // keep looking at the same page
  if (view === 'standby' || view === 'read') { view = 'read'; cur = 0; phase = 'code'; p.seen = true; unread = 0; }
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
  const labels = { standby: '', read: phase === 'meaning' ? 'DECODED' : 'PAGE', menu: 'MENU', book: 'CODEBOOK', edit: 'EDIT', confirm: 'CODEBOOK', info: 'INFO', help: 'HELP' };
  stLabel.textContent = labels[view] || '';
  if (view === 'read' && pages[cur]) slotEl.textContent = slotOf(cur);
  else if (view === 'standby') slotEl.textContent = pages.length ? pad2(pages.length) : '';
  else if (view === 'book' || view === 'edit') slotEl.textContent = pad2(Math.min(bookIdx + 1, book.length + 1));
  else slotEl.textContent = '';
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
        '<div class="sub">' + (pages.length ? pages.length + (pages.length === 1 ? ' PAGE' : ' PAGES') + (unread ? ' / ' + unread + ' NEW' : '') + ' - PRESS READ' : 'NO PAGES') + '</div>';
  } else if (view === 'read') {
    const p = pages[cur];
    if (!p) { view = 'standby'; return render(); }
    if (phase === 'code') {
      h = '<div class="big">' + esc(p.text) + '</div><div class="from">' + fmtTime(p.at) + ' &middot; READ=DECODE</div>';
    } else {
      const { m, extra } = meaningFor(p);
      h = '<div class="mean">' + esc(m) + (extra ? ' ' + esc(extra) : '') + '</div>' +
          '<div class="sub">' + esc(p.text) + '</div><div class="from">FROM ' + esc(p.from) + ' &middot; ' + fmtTime(p.at) + '</div>';
    }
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
  if (view === 'standby' || view === 'read') { view = 'menu'; menuIdx = 0; }
  else if (view === 'menu') {
    const id = MENU[menuIdx].id;
    if (id === 'book') { view = 'book'; bookIdx = 0; }
    else if (id === 'mode') { const order = ['beep', 'vibrate', 'silent']; setMode(order[(order.indexOf(prefs.mode) + 1) % 3]); }
    else if (id === 'night') { prefs.night = !prefs.night; savePrefs(); applyNight(); }
    else if (id === 'demo') { demoPaused = !demoPaused; scheduleDemo(); }
    else if (id === 'page') { view = 'standby'; render(); receivePage(); return; }
    else if (id === 'clear') { pages = []; unread = 0; view = 'standby'; }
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
  try { const c = JSON.parse(localStorage.getItem(LS_CONTACTS)); if (Array.isArray(c)) return c; } catch (e) {}
  return DEFAULT_CONTACTS.map(c => ({ ...c }));
}
function saveContacts() { try { localStorage.setItem(LS_CONTACTS, JSON.stringify(contacts)); } catch (e) {} }
function loadSent() {
  try { const s = JSON.parse(localStorage.getItem(LS_SENT)); if (Array.isArray(s)) return s; } catch (e) {}
  return [];
}
function saveSent() { try { localStorage.setItem(LS_SENT, JSON.stringify(sent)); } catch (e) {} }

const ICON = {
  contacts: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.4"/><path d="M2.8 19.5c.6-3.6 3.1-5.6 6.2-5.6s5.6 2 6.2 5.6"/><circle cx="17" cy="9" r="2.6"/><path d="M16.2 14.2c2.7.1 4.6 1.9 5 4.6"/></svg>',
  draft:    '<svg viewBox="0 0 24 24"><path d="M4 5.5h16v11H9l-5 4z"/><path d="M8 9.5h8M8 12.8h5"/></svg>',
  codebook: '<svg viewBox="0 0 24 24"><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11"/><path d="M9 8h6M9 11h4"/></svg>',
  manex:    '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M12 1.8v3M12 19.2v3M1.8 12h3M19.2 12h3"/><path d="M12 12l4.5-4.5"/></svg>',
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
  { id: 'add',      label: 'Add service',    icon: 'plus',     soon: true },
  { id: 'business', label: 'Business',       icon: 'business', soon: true },
  { id: 'mini',     label: 'Mini app',       icon: 'mini',     soon: true },
  { id: 'info',     label: 'Info & demo',    icon: 'info' },
];
const TITLES = { contacts: 'Contacts', draft: 'Draft New Page', codebook: 'Codebook', add: 'Add service', business: 'Business', mini: 'Mini app', info: 'Info & demo' };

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
  else if (openAppId === 'draft') body.innerHTML = draftHtml();
  else if (openAppId === 'codebook') body.innerHTML = codebookHtml();
  else if (openAppId === 'info') body.innerHTML = infoHtml();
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
  h += '<p class="note small">Demo contacts, saved only in this browser.</p>';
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
  h += '<div class="flash-ok" id="dFlash">' + esc(draft.flash) + '</div>';
  h += '<p class="note small">Loopback demo: Send delivers this page to your own pager above. Real sending to other people needs the Hupage server, which is not built yet.</p>';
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
  return '<p class="note">Hupage mockup ' + VERSION + '. <b>Mockup with demo data only.</b> No server: nothing is really sent or received. Contacts, codebook and sent pages are saved only in this browser.</p>' +
    '<h3>Demo controls</h3><div class="demobtns">' +
    '<button type="button" class="btn" id="iPageNow">Page me now</button>' +
    '<button type="button" class="btn" id="iDemo" aria-pressed="' + demoPaused + '">' + (demoPaused ? 'Resume demo' : 'Pause demo') + '</button>' +
    '<button type="button" class="btn danger" id="iReset">Reset mockup</button></div>' +
    '<p class="note small" id="iDemoNote">' + (demoPaused ? 'Demo feed paused.' : 'Demo feed: a fake trading page from Fortuna every 15\u201330 s.') + '</p>' +
    '<h3>Layout</h3><ul class="infolist"><li>Top half: the pager. READ shows pages and decodes them, SELECT opens the pager menu (codebook, alert mode, demo controls, info).</li>' +
    '<li>Bottom half: service apps. Later these can be third-party or business services, or your own apps like Manexboard.</li></ul>' +
    '<h3>Sending pages</h3><p class="note small">Your demo pager number is 888-0001. Real paging between people needs a server that stores pages and pushes them to phones.</p>';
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
      const number = body.querySelector('#cfNum').value.trim();
      const tag = body.querySelector('#cfTag').value;
      if (!name) { body.querySelector('#cfErr').textContent = 'Please enter a name.'; return; }
      if (!/^[\d\-]{3,12}$/.test(number)) { body.querySelector('#cfErr').textContent = 'Pager number: digits and dashes, e.g. 888-1234.'; return; }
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
  } else if (openAppId === 'info') {
    on('#iPageNow', 'click', () => { unlockAudio(); receivePage(); });
    on('#iDemo', 'click', () => { demoPaused = !demoPaused; scheduleDemo(); renderSheet(); });
    on('#iReset', 'click', () => { if (confirm('Reset the mockup to demo defaults?')) resetMockup(); });
  }
}

$('sheetBack').addEventListener('click', closeApp);
buildGrid();

// start: seed two pages so the screen isn't empty, without alerting
(function seed() {
  const now = Date.now();
  const a = makePage(), b = { text: '0 OK ' + rnd(5980, 6020).toFixed(2), from: 'FORTUNA', at: new Date(now - 60000) };
  a.at = new Date(now - 5000);
  pages = [a, b]; unread = 0;
})();
applyNight();
setMode(prefs.mode);
scheduleDemo();
render();

if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));

// expose a tiny hook for automated tests
window.hupage = { receivePage, version: VERSION, state: () => ({ view, cur, phase, pages: pages.length, unread, mode: prefs.mode, demoPaused, app: openAppId, book: book.map(b => ({ ...b })), contacts: contacts.map(c => ({ ...c })), sent: sent.map(x => ({ ...x })), newest: pages[0] ? { ...pages[0] } : null }) };
})();
