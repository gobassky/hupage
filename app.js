/* Hupage mockup: fake data, no server. Everything stays in this browser (localStorage). */
(() => {
'use strict';

const MAX_SLOTS = 20;
const PAGE_LIMIT = 20;          // characters per page, like a short coded pager message
const LS_BOOK = 'hupage.codebook.v1';
const LS_PREFS = 'hupage.prefs.v1';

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
function updateDemoNote() {
  $('btnDemo').textContent = demoPaused ? 'Resume demo' : 'Pause demo';
  $('btnDemo').setAttribute('aria-pressed', String(demoPaused));
  $('demoNote').textContent = demoPaused ? 'Demo feed paused.' : 'Demo feed: a fake trading page every 15\u201330 s.';
}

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
    h = '<div class="info">HUPAGE MOCKUP<br>DEMO DATA ONLY - NO SERVER<br>PAGES FROM: FORTUNA (FAKE)<br>' + MAX_SLOTS + ' SLOTS, ' + PAGE_LIMIT + ' CHARS EACH<br>NEWEST = SLOT 01<br>SELECT = BACK</div>';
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
    else if (id === 'help') { view = 'help'; }
    else if (id === 'info') { view = 'info'; }
    else if (id === 'exit') { view = 'standby'; }
  } else if (view === 'book') {
    if (bookIdx === book.length) { edit = { idx: book.length, isNew: true, code: '', meaning: '', field: 'code' }; }
    else { edit = { idx: bookIdx, isNew: false, code: book[bookIdx].code, meaning: book[bookIdx].meaning, field: 'meaning' }; }
    view = 'edit';
  } else if (view === 'edit') { saveEdit(); }
  else if (view === 'confirm') {
    if (confirmIdx === 0) { book.splice(edit.idx, 1); saveBook(); bookIdx = Math.min(bookIdx, book.length); }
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
$('btnPageNow').addEventListener('click', () => { unlockAudio(); receivePage(); });
$('btnDemo').addEventListener('click', () => { unlockAudio(); demoPaused = !demoPaused; scheduleDemo(); });
$('btnReset').addEventListener('click', () => {
  unlockAudio();
  book = DEFAULT_BOOK.map(x => ({ ...x })); saveBook();
  pages = []; unread = 0; view = 'standby'; demoPaused = false; scheduleDemo(); render();
});
document.addEventListener('keydown', (e) => {
  if (view === 'edit' && e.target && e.target.classList && e.target.classList.contains('lcdin')) return;
  const map = { ArrowLeft: () => pressArrow(-1), ArrowRight: () => pressArrow(1), Enter: pressRead, ' ': pressRead, Escape: pressSelect, m: pressSelect, M: pressSelect };
  if (map[e.key]) { e.preventDefault(); unlockAudio(); map[e.key](); }
});
setInterval(() => { if (view === 'standby') render(); }, 10000);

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
window.hupage = { receivePage, state: () => ({ view, cur, phase, pages: pages.length, unread, mode: prefs.mode, book: book.map(b => ({ ...b })) }) };
})();
