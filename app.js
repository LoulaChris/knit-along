// PDF.js is loaded lazily so a load failure can't break uploads, counters or notes.
let pdfjsPromise;
function loadPdfjs() {
  pdfjsPromise ||= import('./lib/pdf.min.mjs').then(m => { m.GlobalWorkerOptions.workerSrc = './lib/pdf.worker.min.mjs'; return m; });
  return pdfjsPromise;
}
function showError(msg) {
  const el = $('placeholder');
  el.textContent = msg; el.hidden = false; $('scroller').hidden = true; $('guides').hidden = true;
  console.error(msg);
}
// Patterns: PDF blobs live in IndexedDB; metadata and row counts live in localStorage.
const DB = 'knit-along', STORE = 'pdfs';
const $ = id => document.getElementById(id);

function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode), req = fn(t.objectStore(STORE));
    t.oncomplete = () => res(req.result);
    t.onerror = () => rej(t.error);
  });
}
const savePdf = (id, blob) => tx('readwrite', s => s.put(blob, id));
const loadPdf = id => tx('readonly', s => s.get(id));
const deletePdf = id => tx('readwrite', s => s.delete(id));

// pattern: {id, name, row, repeatLen, notes, ...}
const defaults = () => ({ row: 0, repeatLen: 0, goal: 0, timeMs: 0, notes: '', guideY: 0.3, guideX: 0.5, bandH: 28, bandFollow: false, lastUsed: 0, extras: [] });
let patterns = JSON.parse(localStorage.getItem('patterns') || '[]').map(p => ({
  ...defaults(), row: p.count || 0, ...p,
  name: p.name.replace(/_+/g, ' ').trim()
}));
let currentId = localStorage.getItem('current');
let pdfDoc = null, renderToken = 0;
const persist = () => localStorage.setItem('patterns', JSON.stringify(patterns));
let guidesOn = localStorage.getItem('guides') === '1';
const current = () => patterns.find(p => p.id === currentId);

function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60);
  if (h < 24) return h + (h === 1 ? ' hour ago' : ' hours ago');
  const d = Math.round(h / 24);
  return d < 14 ? d + (d === 1 ? ' day ago' : ' days ago') : new Date(t).toLocaleDateString();
}

function renderExtras(p) {
  const list = $('extraList');
  $('extraEmpty').hidden = p.extras.length > 0;
  list.replaceChildren(...p.extras.map((x, i) => {
    const row = document.createElement('div');
    row.className = 'xrow';
    const mk = (cls, text, label, fn) => Object.assign(document.createElement('button'), { className: cls, textContent: text, title: label, ariaLabel: label, onclick: e => { fn(); e.currentTarget.blur?.(); } });
    const bump = n => { const c = Math.max(0, x.count + n); if (c === x.count) return; snap(p); x.count = c; buzz(8); p.lastUsed = Date.now(); persist(); render(); };
    const cnt = Object.assign(document.createElement('span'), { className: 'xcount', textContent: x.count });
    const del = mk('xdel', '✕', 'Delete counter', () => { if (confirm('Delete this counter?')) { p.extras = p.extras.filter(y => y !== x); persist(); render(); } });
    row.append(mk('xb', '−', `Counter ${i + 1} minus one`, () => bump(-1)), cnt, mk('xb plus', '+', `Counter ${i + 1} plus one`, () => bump(1)), del);
    return row;
  }));
}

function render() {
  $('empty').hidden = patterns.length > 0;
  const sorted = patterns.map((p, i) => [p, i]).sort((a, b) => (b[0].lastUsed || 0) - (a[0].lastUsed || 0) || b[1] - a[1]).map(x => x[0]); // recently worked first; new patterns above untouched ones
  $('list').replaceChildren(...sorted.map(p => {
    const li = document.createElement('li');
    li.className = p.id === currentId ? 'active' : '';
    const pick = Object.assign(document.createElement('button'), { className: 'pick', title: p.name });
    const nm = Object.assign(document.createElement('span'), { className: 'nm', textContent: p.name });
    const when = Object.assign(document.createElement('span'), { className: 'when', textContent: p.lastUsed ? 'Worked on ' + ago(p.lastUsed) : 'Not started' });
    pick.append(nm, when);
    pick.onclick = () => select(p.id);
    const del = Object.assign(document.createElement('button'), { className: 'del', textContent: '✕', title: 'Remove' });
    del.onclick = () => remove(p.id);
    li.append(pick, del);
    return li;
  }));
  const p = current();
  $('counter').hidden = !p;
  if (p) {
    $('name').textContent = p.name;
    $('row').textContent = p.row;
    renderExtras(p);
    $('repeatLen').value = p.repeatLen || '';
    if (document.activeElement !== $('goalLen')) $('goalLen').value = p.goal || '';
    const pct = p.goal > 0 ? Math.min(100, Math.round(p.row / p.goal * 100)) : 0;
    $('goalBar').hidden = !(p.goal > 0);
    $('goalFill').style.width = pct + '%';
    $('goalText').textContent = p.goal > 0 ? `${p.row} / ${p.goal} rows · ${pct}%` : '';
    $('rowUndo').disabled = !(undoStacks[p.id] && undoStacks[p.id].length);
    showTime(p);
    if (document.activeElement !== $('notes')) $('notes').value = p.notes;
    $('repeatInfo').textContent = p.repeatLen > 0 && p.row > 0
      ? `Row ${((p.row - 1) % p.repeatLen) + 1} of ${p.repeatLen} · repeat ${Math.floor((p.row - 1) / p.repeatLen) + 1}`
      : '';
  }
}

let viewId = null; // which pattern the viewer is currently showing
async function select(id) {
  currentId = id;
  localStorage.setItem('current', id);
  render();
  // Drop the previous pattern's pages immediately so stale content never lingers.
  renderToken++;
  viewId = null;
  $('pages').replaceChildren();
  $('scroller').hidden = true;
  $('guides').hidden = true;
  $('pageInfo').textContent = '';
  $('placeholder').textContent = 'Loading…';
  $('placeholder').hidden = false;
  if (pdfDoc) { pdfDoc.destroy(); pdfDoc = null; }
  try {
    const blob = await loadPdf(id);
    if (currentId !== id) return;
    if (!blob) return showError('This pattern\'s PDF is not stored in this browser. Remove it and add the PDF again.');
    const pdfjsLib = await loadPdfjs();
    const doc = await pdfjsLib.getDocument({ data: await blob.arrayBuffer() }).promise;
    if (currentId !== id) { doc.destroy(); return; }
    pdfDoc = doc;
    viewId = id;
    $('scroller').hidden = false;
    $('placeholder').hidden = true;
    await renderPages(true);
  } catch (err) {
    if (currentId !== id) return;
    showError('Could not display this PDF (' + (err && err.message || err) + '). Your pattern is saved; counters and notes still work.');
    return;
  }
  placeGuides();
  if (guidesOn) ensureGuidesVisible();
}

// Pages are stacked and scroll vertically; zoom 1 = page width fits the viewer.
async function renderPages(restoreScroll) {
  const p = current();
  if (!pdfDoc || !p) return;
  const token = ++renderToken, doc = pdfDoc;
  const sc = $('scroller'), pages = $('pages');
  const first = await doc.getPage(1);
  const fit = Math.max((sc.clientWidth - 32) / first.getViewport({ scale: 1 }).width, 0.1);
  const scale = fit * (p.zoom || 1), dpr = Math.min(window.devicePixelRatio || 1, 2); // cap: iOS limits canvas memory
  const canvases = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    if (token !== renderToken) return;
    const vp = page.getViewport({ scale });
    const cv = document.createElement('canvas');
    cv.width = Math.floor(vp.width * dpr); cv.height = Math.floor(vp.height * dpr);
    cv.style.width = vp.width + 'px'; cv.style.height = vp.height + 'px';
    canvases.push({ cv, page });
  }
  pages.replaceChildren(...canvases.map(c => c.cv));
  placeGuides();
  updatePageInfo();
  if (restoreScroll) {
    sc.scrollLeft = (p.scrollX || 0) * sc.scrollWidth;
    sc.scrollTop = (p.scrollY || 0) * sc.scrollHeight;
  }
  for (const { cv, page } of canvases) {
    if (token !== renderToken) return;
    await page.render({ canvasContext: cv.getContext('2d'), canvas: cv, viewport: page.getViewport({ scale: scale * dpr }) }).promise;
  }
}

function updatePageInfo() {
  const cvs = [...$('pages').children];
  if (!pdfDoc || !cvs.length) { $('pageInfo').textContent = ''; return; }
  const sc = $('scroller'), probe = sc.scrollTop + sc.clientHeight / 3;
  let n = cvs.findIndex(cv => cv.offsetTop + cv.offsetHeight > probe);
  if (n < 0) n = cvs.length - 1;
  $('pageInfo').textContent = `Page ${n + 1} / ${cvs.length}`;
}
$('scroller').addEventListener('scroll', updatePageInfo);

let scrollTimer;
$('scroller').addEventListener('scroll', () => {
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => {
    const p = current(), sc = $('scroller'); if (!p || p.id !== viewId) return;
    p.scrollX = sc.scrollLeft / sc.scrollWidth; p.scrollY = sc.scrollTop / sc.scrollHeight; persist();
  }, 200);
});
function zoom(f) {
  const p = current(); if (!p) return;
  p.zoom = Math.min(4, Math.max(0.4, (p.zoom || 1) * f)); persist();
  const sc = $('scroller'), rx = sc.scrollLeft / sc.scrollWidth, ry = sc.scrollTop / sc.scrollHeight;
  p.scrollX = rx; p.scrollY = ry;
  renderPages(true);
}
// --- Pinch to zoom (touch), ctrl+wheel / trackpad pinch (desktop).
(() => {
  const sc = $('scroller'), pages = $('pages');
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  let d0 = 0, ratio = 1;
  sc.addEventListener('touchstart', e => { if (e.touches.length === 2) { d0 = dist(e.touches); ratio = 1; } }, { passive: true });
  sc.addEventListener('touchmove', e => {
    if (e.touches.length !== 2 || !d0) return;
    e.preventDefault();
    ratio = Math.min(3, Math.max(0.4, dist(e.touches) / d0));
    pages.style.transformOrigin = '50% 0'; pages.style.transform = `scale(${ratio})`;
    $('guides').style.visibility = 'hidden';
  }, { passive: false });
  const end = () => {
    if (!d0) return;
    const r = ratio; d0 = 0; ratio = 1;
    pages.style.transform = ''; $('guides').style.visibility = '';
    if (Math.abs(r - 1) > 0.08) zoom(r);
  };
  sc.addEventListener('touchend', e => { if (e.touches.length < 2) end(); });
  sc.addEventListener('touchcancel', end);
  let wheelAcc = 1, wheelTimer;
  sc.addEventListener('wheel', e => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    wheelAcc *= Math.exp(-e.deltaY * 0.01);
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => { const r = wheelAcc; wheelAcc = 1; zoom(r); }, 150);
  }, { passive: false });
  if (!navigator.maxTouchPoints) { // Safari on Mac sends gesture events for trackpad pinch
    sc.addEventListener('gesturestart', e => e.preventDefault());
    sc.addEventListener('gesturechange', e => e.preventDefault());
    sc.addEventListener('gestureend', e => { e.preventDefault(); if (Math.abs(e.scale - 1) > 0.05) zoom(e.scale); });
  }
})();
$('zoomIn').onclick = e => { zoom(1.25); e.currentTarget.blur(); };
$('zoomOut').onclick = e => { zoom(0.8); e.currentTarget.blur(); };
let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => renderPages(true), 250); });

async function remove(id) {
  if (!confirm('Remove this pattern and its row count?')) return;
  await deletePdf(id);
  patterns = patterns.filter(p => p.id !== id);
  persist();
  if (currentId === id) {
    currentId = null; localStorage.removeItem('current');
    if (pdfDoc) { pdfDoc.destroy(); pdfDoc = null; }
    $('scroller').hidden = true; $('placeholder').hidden = false; $('pages').replaceChildren();
  }
  render();
  placeGuides();
}

$('file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; addPdf(f); };
async function addPdf(f) {
  if (!f) return;
  if (f.type !== 'application/pdf' && !/\.pdf$/i.test(f.name)) return alert('Please choose a PDF file.');
  const id = crypto.randomUUID();
  await savePdf(id, f);
  patterns.push({ ...defaults(), id, name: f.name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim() });
  persist();
  select(id);
}
// Drag a PDF anywhere onto the window to add it.
let dragDepth = 0;
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
addEventListener('dragenter', e => { if (hasFiles(e)) { dragDepth++; document.body.classList.add('dropping'); } });
addEventListener('dragleave', e => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dropping'); } });
addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('drop', async e => {
  if (!hasFiles(e)) return;
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dropping');
  for (const f of e.dataTransfer.files) await addPdf(f);
});

function change(field, n) {
  const p = current(); if (!p) return;
  const before = p[field], after = Math.max(0, before + n);
  if (after === before) return;
  snap(p);
  p[field] = after; p.lastUsed = Date.now();
  if (field === 'row' && p.bandFollow) stepBand(after > before ? 1 : -1);
  if (field === 'row' && after > before) celebrate(p);
  else buzz(8);
  persist(); render();
}
function reset(field, label) {
  const p = current();
  if (p && p[field] && confirm(`Reset ${label} to 0? (You can undo this.)`)) { snap(p); p[field] = 0; persist(); render(); }
}

// --- Undo: a per-pattern history of row, counter and band positions (kept for this session).
const undoStacks = {};
function snap(p) {
  const st = undoStacks[p.id] ||= [];
  st.push({ row: p.row, guideY: p.guideY, extras: Object.fromEntries(p.extras.map(x => [x.id, x.count])) });
  if (st.length > 100) st.shift();
}
function undo() {
  const p = current(); if (!p) return;
  const s = (undoStacks[p.id] || []).pop();
  if (!s) return toast('Nothing to undo');
  p.row = s.row; p.guideY = s.guideY;
  for (const x of p.extras) if (x.id in s.extras) x.count = s.extras[x.id];
  persist(); render(); placeGuides(); buzz(8); toast('Undone');
}

// --- Feedback: haptics, toasts, and a pulse when a repeat or the goal is completed.
function buzz(p) { try { navigator.vibrate?.(p); } catch { /* unsupported */ } }
let toastTimer;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}
function celebrate(p) {
  const repeatDone = p.repeatLen > 0 && p.row % p.repeatLen === 0, goalDone = p.goal > 0 && p.row === p.goal;
  if (!repeatDone && !goalDone) return buzz(8);
  buzz([30, 40, 30]);
  const r = $('row'); r.classList.remove('pulse'); void r.offsetWidth; r.classList.add('pulse');
  toast(goalDone ? '🎉 Goal reached!' : `✨ Repeat ${p.row / p.repeatLen} complete`);
}
// Blur after click so Space doesn't also re-trigger the focused button.
const on = (id, fn) => $(id).addEventListener('click', e => { fn(); e.currentTarget.blur(); });
on('rowInc', () => change('row', 1));
on('rowDec', () => change('row', -1));
on('rowReset', () => reset('row', 'row count'));
on('rowUndo', undo);

$('repeatLen').oninput = e => { const p = current(); if (p) { p.repeatLen = Math.max(0, parseInt(e.target.value, 10) || 0); persist(); render(); } };
$('goalLen').oninput = e => { const p = current(); if (p) { p.goal = Math.max(0, parseInt(e.target.value, 10) || 0); persist(); render(); } };
$('notes').oninput = e => { const p = current(); if (p) { p.notes = e.target.value; persist(); } };

document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'z' && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && current()) { undo(); e.preventDefault(); return; }
  if (e.altKey && !e.metaKey && !e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && current()) {
    stepBand(e.key === 'ArrowUp' ? -1 : 1); e.preventDefault(); return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey || !current()) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  const k = e.key;
  if (k === ' ' || k === 'ArrowUp') change('row', 1);
  else if (k === 'ArrowDown') change('row', -1);
  else return;
  e.preventDefault();
});

// --- Line guides are drawn over the viewer (so their handles are always visible) but are anchored to the
// page content: positions are fractions of the page strip, mapped to screen coordinates on every scroll.
function geom() {
  const v = $('viewer').getBoundingClientRect(), s = $('strip').getBoundingClientRect();
  return { v, s, ox: s.left - v.left, oy: s.top - v.top };
}
function placeGuides() {
  const p = current(), on = guidesOn && p && pdfDoc;
  $('guides').hidden = !on;
  $('guideToggle').setAttribute('aria-pressed', String(guidesOn));
  if (!on) return;
  const { ox, oy, s } = geom(), band = $('hband');
  band.style.height = (p.bandH || 28) + 'px';
  $('hFollow').setAttribute('aria-pressed', String(!!p.bandFollow));
  const y = oy + p.guideY * s.height, x = ox + p.guideX * s.width;
  band.style.top = y + 'px';
  $('vline').style.left = x + 'px';
  $('hgrip').style.top = (y + band.offsetHeight / 2 - 12) + 'px';
  $('hctl').style.top = (y + band.offsetHeight / 2 - 14) + 'px';
  $('vgrip').style.left = x + 'px';
}
// If a guide is scrolled out of view (or never was in view), bring it to the middle of what you can see.
function ensureGuidesVisible() {
  const p = current(); if (!p || !pdfDoc) return;
  const { v, s, ox, oy } = geom();
  const x = ox + p.guideX * s.width, y = oy + p.guideY * s.height;
  if (x < 20 || x > v.width - 20) p.guideX = Math.min(Math.max((v.width / 2 - ox) / s.width, 0), 1);
  if (y < 0 || y > v.height - 40) p.guideY = Math.min(Math.max((v.height / 3 - oy) / s.height, 0), 1);
  persist(); placeGuides();
}
function dragGuide(gripEl, axis) {
  gripEl.addEventListener('pointerdown', e => {
    const p = current(); if (!p) return;
    e.preventDefault();
    gripEl.setPointerCapture(e.pointerId);
    const move = ev => {
      const r = $('strip').getBoundingClientRect();
      if (axis === 'y') p.guideY = Math.min(Math.max((ev.clientY - r.top - $('hband').offsetHeight / 2) / r.height, 0), 1);
      else p.guideX = Math.min(Math.max((ev.clientX - r.left) / r.width, 0), 1);
      placeGuides();
    };
    const up = () => { gripEl.removeEventListener('pointermove', move); gripEl.removeEventListener('pointerup', up); gripEl.removeEventListener('pointercancel', up); persist(); };
    gripEl.addEventListener('pointermove', move);
    gripEl.addEventListener('pointerup', up);
    gripEl.addEventListener('pointercancel', up);
  });
}
function stepBand(dir) {
  const p = current(); if (!p || !pdfDoc || !guidesOn) return;
  const h = $('strip').offsetHeight || 1;
  p.guideY = Math.min(Math.max(p.guideY + dir * (p.bandH || 28) / h, 0), 1);
  persist(); placeGuides();
}
function resizeBand(d) {
  const p = current(); if (!p) return;
  p.bandH = Math.min(120, Math.max(12, (p.bandH || 28) + d));
  persist(); placeGuides();
}
const tap = (id, fn) => $(id).addEventListener('click', e => { fn(); e.currentTarget.blur(); });
tap('hFollow', () => { const p = current(); if (p) { p.bandFollow = !p.bandFollow; persist(); placeGuides(); } });
tap('hUp', () => stepBand(-1)); tap('hDown', () => stepBand(1));
tap('hSmaller', () => resizeBand(-4)); tap('hBigger', () => resizeBand(4));
dragGuide($('hgrip'), 'y');
dragGuide($('vgrip'), 'x');
$('scroller').addEventListener('scroll', placeGuides);
$('guideToggle').onclick = e => { guidesOn = !guidesOn; localStorage.setItem('guides', guidesOn ? '1' : '0'); placeGuides(); if (guidesOn) ensureGuidesVisible(); e.currentTarget.blur(); };

// --- Backup / restore: one JSON file holding patterns (counts, notes, guides) and their PDFs.
const blobToDataUrl = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
$('backup').onclick = async e => {
  e.currentTarget.blur();
  if (!patterns.length) return alert('Nothing to back up yet.');
  try {
    const pdfs = {};
    for (const p of patterns) { const b = await loadPdf(p.id); if (b) pdfs[p.id] = await blobToDataUrl(b); }
    const file = new Blob([JSON.stringify({ app: 'knit-along', version: 1, patterns, pdfs })], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: `knit-along-backup-${new Date().toISOString().slice(0, 10)}.json` });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch (err) { alert('Backup failed: ' + err.message); }
};
$('restore').onclick = e => { $('restoreFile').click(); e.currentTarget.blur(); };
$('restoreFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (data.app !== 'knit-along' || !Array.isArray(data.patterns)) throw new Error('not a Knit Along backup');
    if (!confirm(`Restore ${data.patterns.length} pattern(s)? Patterns with the same id are replaced; others are kept.`)) return;
    for (const p of data.patterns) {
      const url = data.pdfs && data.pdfs[p.id];
      if (url) await savePdf(p.id, await (await fetch(url)).blob());
      const norm = { ...defaults(), ...p };
      const i = patterns.findIndex(x => x.id === p.id);
      if (i >= 0) patterns[i] = norm; else patterns.push(norm);
    }
    persist(); render();
    if (!current() && patterns.length) select(patterns[0].id);
  } catch (err) { alert('Could not restore: ' + err.message); }
};

$('name').title = 'Click to rename';
$('name').onclick = () => {
  const p = current(); if (!p) return;
  const n = prompt('Rename pattern', p.name);
  if (n && n.trim()) { p.name = n.trim(); persist(); render(); }
};

$('addCounter').onclick = e => {
  e.currentTarget.blur();
  const p = current(); if (!p) return;
  p.extras.push({ id: crypto.randomUUID(), count: 0 });
  persist(); render();
};

// --- Notes toggle (small screens), install/offline, keep-awake, persistent storage.
$('notesToggle').onclick = e => {
  const on = $('counter').classList.toggle('show-notes');
  e.currentTarget.setAttribute('aria-expanded', String(on));
  e.currentTarget.blur();
};
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(err => console.warn('Service worker not registered:', err));
}
navigator.storage?.persist?.().catch(() => {});
let wakeLock = null;
async function keepAwake() {
  try { if (!wakeLock && document.visibilityState === 'visible') { wakeLock = await navigator.wakeLock?.request('screen'); wakeLock?.addEventListener('release', () => { wakeLock = null; }); } } catch { /* not allowed; ignore */ }
}
document.addEventListener('visibilitychange', keepAwake);
document.addEventListener('pointerdown', keepAwake, { once: true }); // some browsers need a user gesture

// --- Knitting time: counts while a pattern is open, the tab is visible and you've touched something in the last 5 minutes.
function fmtTime(ms) { const m = Math.floor(ms / 60000); return m < 60 ? m + 'm' : Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm'; }
function showTime(p) { $('timeInfo').textContent = '⏱ ' + fmtTime(p.timeMs || 0); }
let lastActive = Date.now(), lastTick = Date.now();
for (const ev of ['pointerdown', 'keydown', 'scroll', 'wheel', 'touchstart']) addEventListener(ev, () => { lastActive = Date.now(); }, { passive: true, capture: true });
setInterval(() => {
  const now = Date.now(), dt = Math.min(now - lastTick, 20000); lastTick = now;
  const p = current();
  if (!p || document.hidden || now - lastActive > 300000) return;
  p.timeMs = (p.timeMs || 0) + dt; persist(); showTime(p);
}, 15000);

persist();
render();
if (currentId && current()) select(currentId); else currentId = null;
