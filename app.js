import { getDocument, GlobalWorkerOptions } from './vendor/pdf.min.mjs';
import { uid, titleFromFilename, matchesQuery, fmtSize, parseTags, findMatches, nearStroke } from './util.js';

GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';

const view = document.getElementById('view');
const topbar = document.getElementById('topbar');
const dlg = document.getElementById('dlg');
const filepick = document.getElementById('filepick');

const ICONS = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4.5-4.5"/>',
  edit: '<path d="M17 3l4 4L8 20H4v-4L17 3z"/>',
  pen: '<path d="M17 3l4 4L8 20H4v-4L17 3z"/>',
  hl: '<path d="m9 11 6 6M5 21h14M13 3l8 8-7 7-8-8 7-7z"/>',
  erase: '<path d="M20 20H9l-5-5a2 2 0 0 1 0-3l7-7a2 2 0 0 1 3 0l6 6a2 2 0 0 1 0 3l-6 6"/>',
  undo: '<path d="M3 7v6h6"/><path d="M3 13a9 9 0 1 0 3-7.7L3 8"/>',
  toc: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
};
const icon = n =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[n]}</svg>`;

// ---------- IndexedDB ----------
let db;
function openDB() {
  return new Promise((res, rej) => {
    const req = indexedDB.open('pdfshelf', 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('libraries')) d.createObjectStore('libraries', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('books')) d.createObjectStore('books', { keyPath: 'id' }).createIndex('libraryId', 'libraryId');
      if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('annots')) d.createObjectStore('annots', { keyPath: 'id' });
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}
const op = (store, mode, fn) => new Promise((res, rej) => {
  const t = db.transaction(store, mode);
  const r = fn(t.objectStore(store));
  t.oncomplete = () => res(r.result);
  t.onerror = () => rej(t.error);
});
const dbPut = (s, v) => op(s, 'readwrite', st => st.put(v));
const dbDel = (s, k) => op(s, 'readwrite', st => st.delete(k));
const dbGet = (s, k) => op(s, 'readonly', st => st.get(k));
const dbAll = s => op(s, 'readonly', st => st.getAll());
const booksIn = libId => op('books', 'readonly', st => st.index('libraryId').getAll(libId));

// ---------- routing ----------
let reader = null;
function route() {
  const go = () => {
    if (reader) { reader.task.destroy(); reader = null; }
    document.body.classList.remove('zen');
    const [, seg, id] = location.hash.split('/');
    if (seg === 'lib') return renderLibrary(id);
    if (seg === 'read') return renderReader(id);
    return renderHome();
  };
  if (document.startViewTransition) document.startViewTransition(go);
  else go();
}
window.addEventListener('hashchange', route);
window.addEventListener('resize', () => { if (reader?.fit) drawPage(); }); // rotation refit

// ---------- dialogs ----------
function menu(title, items) {
  dlg.innerHTML = '';
  const h = document.createElement('h3');
  h.textContent = title;
  dlg.append(h);
  for (const [label, fn] of items) {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = () => { dlg.close(); fn(); };
    dlg.append(b);
  }
  const c = document.createElement('button');
  c.textContent = 'Cancel';
  c.className = 'cancel';
  c.onclick = () => dlg.close();
  dlg.append(c);
  dlg.showModal();
}

// ---------- home ----------
async function renderHome() {
  const [libs, books] = await Promise.all([dbAll('libraries'), dbAll('books')]);
  const libName = id => libs.find(l => l.id === id)?.name || '?';

  topbar.innerHTML = '<h1>Shelf</h1><button id="newlib">+ Library</button>';
  topbar.querySelector('#newlib').onclick = async () => {
    const name = prompt('Library name:');
    if (!name?.trim()) return;
    await dbPut('libraries', { id: uid(), name: name.trim(), createdAt: Date.now() });
    route();
  };

  view.innerHTML = `
    <input id="search" type="search" placeholder="Search all books by title or #tag">
    <div id="results"></div>
    <div id="shelves"></div>`;
  const results = view.querySelector('#results');
  const shelves = view.querySelector('#shelves');

  const favs = books.filter(b => b.favorite);
  if (favs.length) {
    shelves.appendChild(document.createElement('h2')).textContent = 'Favorites';
    const row = document.createElement('div');
    row.className = 'booklist';
    favs.forEach(b => row.append(bookCard(b, libName(b.libraryId))));
    shelves.append(row);
  }

  shelves.appendChild(document.createElement('h2')).textContent = 'Libraries';
  if (!libs.length) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'No libraries yet. Tap “+ Library” to create one (e.g. Textbooks, Fiction, Papers).';
    shelves.append(p);
  }
  const grid = document.createElement('div');
  grid.className = 'libgrid';
  for (const lib of libs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    const inLib = books.filter(b => b.libraryId === lib.id);
    const card = document.createElement('div');
    card.className = 'libcard';
    card.innerHTML = '<div class="libname"></div><div class="libmeta"></div><button class="more">⋮</button>';
    card.querySelector('.libname').textContent = lib.name;
    card.querySelector('.libmeta').textContent =
      `${inLib.length} PDF${inLib.length === 1 ? '' : 's'} · ${fmtSize(inLib.reduce((s, b) => s + b.size, 0))}`;
    card.onclick = () => { location.hash = `#/lib/${lib.id}`; };
    card.querySelector('.more').onclick = e => {
      e.stopPropagation();
      menu(lib.name, [
        ['Rename', async () => {
          const name = prompt('Rename library:', lib.name);
          if (!name?.trim()) return;
          lib.name = name.trim();
          await dbPut('libraries', lib);
          route();
        }],
        ['Delete library and its PDFs', async () => {
          if (!confirm(`Delete "${lib.name}" and its ${inLib.length} PDF(s)? This cannot be undone.`)) return;
          for (const b of inLib) { await dbDel('books', b.id); await dbDel('files', b.id); await dbDel('annots', b.id); }
          await dbDel('libraries', lib.id);
          route();
        }],
      ]);
    };
    grid.append(card);
  }
  shelves.append(grid);

  view.querySelector('#search').oninput = e => {
    const q = e.target.value;
    results.innerHTML = '';
    shelves.hidden = !!q.trim();
    if (!q.trim()) return;
    const hits = books.filter(b => matchesQuery(b, q));
    if (!hits.length) { results.innerHTML = '<p class="empty">No matches.</p>'; return; }
    results.className = 'booklist';
    hits.forEach(b => results.append(bookCard(b, libName(b.libraryId))));
  };
}

// ---------- library ----------
async function renderLibrary(libId) {
  const lib = await dbGet('libraries', libId);
  if (!lib) { location.hash = '#/'; return; }
  const books = await booksIn(libId);

  topbar.innerHTML = '<button id="back" class="icon">‹</button><h1></h1><button id="add">+ Add PDFs</button>';
  topbar.querySelector('h1').textContent = lib.name;
  topbar.querySelector('#back').onclick = () => { location.hash = '#/'; };
  const addBtn = topbar.querySelector('#add');
  addBtn.onclick = () => filepick.click();
  filepick.onchange = async () => {
    const files = [...filepick.files];
    filepick.value = '';
    addBtn.disabled = true;
    for (let i = 0; i < files.length; i++) {
      addBtn.textContent = `Importing ${i + 1}/${files.length}…`;
      await importFile(libId, files[i]);
    }
    route();
  };

  view.innerHTML = '';
  if (!books.length) {
    view.innerHTML = '<p class="empty">No PDFs here yet. Tap “+ Add PDFs” to import from your device.</p>';
    return;
  }
  const SORTS = {
    title: (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }),
    added: (a, b) => (b.addedAt || 0) - (a.addedAt || 0),
    size: (a, b) => b.size - a.size,
  };
  const sel = document.createElement('select');
  sel.id = 'sort';
  sel.innerHTML = `<option value="title">Sort: Title</option>
    <option value="added">Sort: Recently added</option>
    <option value="size">Sort: Largest</option>`;
  sel.value = lib.sort || 'title';
  const list = document.createElement('div');
  list.className = 'booklist';
  const fill = () => {
    list.innerHTML = '';
    books.sort(SORTS[sel.value] || SORTS.title).forEach(b => list.append(bookCard(b)));
  };
  sel.onchange = () => { lib.sort = sel.value; dbPut('libraries', lib); fill(); };
  fill();
  view.append(sel, list);
}

async function importFile(libId, f) {
  let pages = 0, thumb = '';
  try {
    const task = getDocument({ data: await f.arrayBuffer() });
    const pdf = await task.promise;
    pages = pdf.numPages;
    thumb = await renderThumb(pdf);
    await task.destroy();
  } catch (err) {
    console.error('import failed:', err);
    alert(`Skipped "${f.name}" — could not be read as a PDF.`);
    return;
  }
  const id = uid();
  await dbPut('files', { id, blob: f });
  await dbPut('books', {
    id, libraryId: libId, title: titleFromFilename(f.name),
    tags: [], favorite: false, lastPage: 1, pages, size: f.size,
    addedAt: Date.now(), thumb,
  });
}

async function renderThumb(pdf) {
  const page = await pdf.getPage(1);
  const scale = 120 / page.getViewport({ scale: 1 }).width;
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = vp.width;
  c.height = vp.height;
  await page.render({ canvas: c, canvasContext: c.getContext('2d'), viewport: vp }).promise;
  return c.toDataURL('image/jpeg', 0.7);
}

// ---------- book card + actions ----------
function bookCard(b, sub) {
  const el = document.createElement('div');
  el.className = 'book';
  el.innerHTML = `<div class="thumb">${b.thumb ? `<img src="${b.thumb}" alt="">` : '📄'}</div>
    <div class="info"><div class="title"></div><div class="meta"></div><div class="tags"></div></div>
    <button class="more">⋮</button>`;
  el.querySelector('.title').textContent = (b.favorite ? '★ ' : '') + b.title;
  el.querySelector('.meta').textContent =
    `${b.pages || '?'} pp · ${fmtSize(b.size)}${sub ? ' · ' + sub : ''}`;
  el.querySelector('.tags').textContent = (b.tags || []).map(t => '#' + t).join(' ');
  el.onclick = () => { location.hash = `#/read/${b.id}`; };
  el.querySelector('.more').onclick = e => { e.stopPropagation(); bookMenu(b); };
  return el;
}

async function bookMenu(b) {
  menu(b.title, [
    ['Rename', async () => {
      const t = prompt('Title:', b.title);
      if (!t?.trim()) return;
      b.title = t.trim();
      await dbPut('books', b);
      route();
    }],
    ['Edit tags', async () => {
      const s = prompt('Tags (comma-separated):', (b.tags || []).join(', '));
      if (s === null) return;
      b.tags = parseTags(s);
      await dbPut('books', b);
      route();
    }],
    [b.favorite ? 'Remove from favorites' : 'Add to favorites', async () => {
      b.favorite = !b.favorite;
      await dbPut('books', b);
      route();
    }],
    ['Move to another library', async () => {
      const libs = (await dbAll('libraries')).filter(l => l.id !== b.libraryId);
      if (!libs.length) { alert('No other library exists. Create one first.'); return; }
      menu('Move to…', libs.map(l => [l.name, async () => {
        b.libraryId = l.id;
        await dbPut('books', b);
        route();
      }]));
    }],
    ['Export (share / download)', () => exportBook(b)],
    ['Delete', async () => {
      if (!confirm(`Delete "${b.title}"?`)) return;
      await dbDel('books', b.id);
      await dbDel('files', b.id);
      await dbDel('annots', b.id);
      route();
    }],
  ]);
}

async function exportBook(b) {
  const rec = await dbGet('files', b.id);
  if (!rec) { alert('File missing.'); return; }
  // ponytail: exports the original PDF; annotations stay in-app (embedding needs a pdf writer lib).
  const file = new File([rec.blob], b.title.replace(/[\\/:*?"<>|]/g, '_') + '.pdf', { type: 'application/pdf' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: b.title }); } catch { /* user cancelled */ }
    return;
  }
  const url = URL.createObjectURL(rec.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.click();
  URL.revokeObjectURL(url);
}

// ---------- reader ----------
const PEN_COLORS = ['#1f2937', '#2563eb', '#dc2626', '#16a34a'];
const HL_COLOR = '#facc15';

async function renderReader(id) {
  const book = await dbGet('books', id);
  const rec = await dbGet('files', id);
  if (!book || !rec) { location.hash = '#/'; return; }

  topbar.innerHTML = `<button id="back" class="icon">‹</button><h1></h1>
    <button id="tocbtn" class="icon" title="Chapters">${icon('toc')}</button>
    <button id="searchbtn" class="icon" title="Search in PDF">${icon('search')}</button>
    <button id="annotbtn" class="icon" title="Annotate">${icon('edit')}</button>`;
  topbar.querySelector('h1').textContent = book.title;
  topbar.querySelector('#back').onclick = () => { location.hash = `#/lib/${book.libraryId}`; };

  view.innerHTML = `
    <div id="toolbar">
      <button data-tool="pen" title="Pen">${icon('pen')}</button>
      <button data-tool="hl" title="Highlighter">${icon('hl')}</button>
      <button data-tool="erase" title="Eraser">${icon('erase')}</button>
      <span class="sep"></span>
      ${PEN_COLORS.map(c => `<button class="dot" data-color="${c}" style="background:${c}"></button>`).join('')}
      <span class="sep"></span>
      <button id="undo" title="Undo">${icon('undo')}</button>
    </div>
    <div id="pagewrap"><div id="pagestack"><canvas id="page"></canvas><canvas id="ink"></canvas></div></div>
    <div id="readerbar">
      <button id="prev">‹</button>
      <input id="pgslider" type="range" min="1" value="1">
      <button id="next">›</button>
      <span id="pgind"></span>
      <button id="zout">−</button>
      <button id="zin">+</button>
    </div>`;

  const task = getDocument({ data: await rec.blob.arrayBuffer() });
  const pdf = await task.promise;
  const annots = (await dbGet('annots', id)) || { id, pages: {} };
  reader = {
    task, pdf, book, annots,
    page: Math.min(book.lastPage || 1, pdf.numPages),
    scale: 0, fit: true, tool: null, color: PEN_COLORS[0], live: null, flash: null, flashRects: null,
  };

  const slider = view.querySelector('#pgslider');
  slider.max = pdf.numPages;
  slider.onchange = () => { reader.page = +slider.value; drawPage(); };
  view.querySelector('#prev').onclick = () => { if (reader.page > 1) { reader.page--; drawPage(); } };
  view.querySelector('#next').onclick = () => { if (reader.page < pdf.numPages) { reader.page++; drawPage(); } };
  view.querySelector('#zin').onclick = () => { reader.fit = false; reader.scale = Math.min(6, reader.scale * 1.25); drawPage(); };
  view.querySelector('#zout').onclick = () => { reader.fit = false; reader.scale = Math.max(0.3, reader.scale * 0.8); drawPage(); };
  topbar.querySelector('#searchbtn').onclick = openPdfSearch;
  topbar.querySelector('#tocbtn').onclick = openChapters;

  // annotation toolbar
  const toolbar = view.querySelector('#toolbar');
  const ink = view.querySelector('#ink');
  const setTool = t => {
    reader.tool = t;
    ink.classList.toggle('active', !!t);
    toolbar.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
  };
  topbar.querySelector('#annotbtn').onclick = () => {
    const open = toolbar.classList.toggle('open');
    topbar.querySelector('#annotbtn').classList.toggle('on', open);
    setTool(open ? 'pen' : null);
  };
  toolbar.querySelectorAll('[data-tool]').forEach(b => {
    b.onclick = () => setTool(reader.tool === b.dataset.tool ? null : b.dataset.tool);
  });
  toolbar.querySelectorAll('.dot').forEach(d => {
    d.onclick = () => {
      reader.color = d.dataset.color;
      toolbar.querySelectorAll('.dot').forEach(x => x.classList.toggle('on', x === d));
      if (reader.tool === 'erase') setTool('pen');
    };
  });
  toolbar.querySelector('.dot').classList.add('on');
  toolbar.querySelector('#undo').onclick = () => {
    const strokes = reader.annots.pages[reader.page];
    if (strokes?.length) { strokes.pop(); saveAnnots(); drawOverlay(); }
  };

  // drawing (coords stored in scale-1 viewport units, zoom-independent)
  const toPdf = e => {
    const r = ink.getBoundingClientRect();
    return [(e.clientX - r.left) / reader.scale, (e.clientY - r.top) / reader.scale];
  };
  ink.addEventListener('pointerdown', e => {
    if (!reader.tool) return;
    e.preventDefault();
    ink.setPointerCapture(e.pointerId);
    const [x, y] = toPdf(e);
    if (reader.tool === 'erase') return eraseAt(x, y);
    reader.live = {
      tool: reader.tool,
      color: reader.tool === 'hl' ? HL_COLOR : reader.color,
      width: reader.tool === 'hl' ? 12 : 1.5,
      points: [[x, y]],
    };
  });
  ink.addEventListener('pointermove', e => {
    if (!reader.tool) return;
    const [x, y] = toPdf(e);
    if (reader.tool === 'erase') { if (e.buttons) eraseAt(x, y); return; }
    if (!reader.live) return;
    reader.live.points.push([x, y]);
    drawOverlay(); // ponytail: full redraw per move; segment-only drawing if it ever lags
  });
  const endStroke = () => {
    if (!reader.live) return;
    (reader.annots.pages[reader.page] ??= []).push(reader.live);
    reader.live = null;
    saveAnnots();
    drawOverlay();
  };
  ink.addEventListener('pointerup', endStroke);
  ink.addEventListener('pointercancel', () => { reader.live = null; drawOverlay(); });

  function eraseAt(x, y) {
    const strokes = reader.annots.pages[reader.page];
    if (!strokes) return;
    const keep = strokes.filter(s => !nearStroke(s.points, x, y, 10));
    if (keep.length !== strokes.length) {
      reader.annots.pages[reader.page] = keep;
      saveAnnots();
      drawOverlay();
    }
  }

  // swipe to turn pages (when not annotating and not zoomed past screen width)
  const wrap = view.querySelector('#pagewrap');
  let tx = 0, ty = 0;
  wrap.addEventListener('touchstart', e => {
    tx = e.changedTouches[0].clientX;
    ty = e.changedTouches[0].clientY;
  }, { passive: true });
  wrap.addEventListener('touchend', e => {
    if (reader.tool || wrap.scrollWidth > wrap.clientWidth + 4) return;
    const dx = e.changedTouches[0].clientX - tx;
    const dy = e.changedTouches[0].clientY - ty;
    if (Math.abs(dx) < 60 || Math.abs(dy) > 60) return;
    if (dx < 0 && reader.page < pdf.numPages) { reader.page++; drawPage(); }
    else if (dx > 0 && reader.page > 1) { reader.page--; drawPage(); }
  });

  // auto-fade top/bottom bars; double-tap the page to toggle them back
  let hideTimer, lastTap = 0;
  const chrome = show => {
    document.body.classList.toggle('zen', !show);
    clearTimeout(hideTimer);
    if (show) hideTimer = setTimeout(() => { if (reader && !reader.tool) document.body.classList.add('zen'); }, 3000);
  };
  chrome(true);
  for (const bar of [topbar, view.querySelector('#readerbar')]) {
    bar.addEventListener('pointerdown', () => chrome(true));
  }
  wrap.addEventListener('click', () => {
    const now = performance.now();
    if (now - lastTap < 300) chrome(document.body.classList.contains('zen'));
    lastTap = now;
  });

  drawPage();
}

const saveAnnots = () => dbPut('annots', reader.annots);

async function drawPage() {
  const { pdf, book, page } = reader;
  const p = await pdf.getPage(page);
  if (reader.fit) {
    // pages can differ in size — refit every page so none gets letterboxed
    reader.scale = view.querySelector('#pagewrap').clientWidth / p.getViewport({ scale: 1 }).width;
  }
  const dpr = devicePixelRatio || 1;
  const vp = p.getViewport({ scale: reader.scale * dpr });
  const canvas = view.querySelector('#page');
  const ink = view.querySelector('#ink');
  for (const c of [canvas, ink]) {
    c.width = vp.width;
    c.height = vp.height;
    c.style.width = vp.width / dpr + 'px';
  }
  await p.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp }).promise;

  reader.flashRects = null;
  if (reader.flash?.page === page) {
    const tc = await p.getTextContent();
    reader.flashRects = reader.flash.idxs.map(ix => {
      const it = tc.items[ix];
      if (!it) return null;
      const [, , , , e, f] = it.transform;
      const p1 = vp.convertToViewportPoint(e, f);
      const p2 = vp.convertToViewportPoint(e + it.width, f + it.height);
      return [Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.abs(p2[0] - p1[0]), Math.abs(p2[1] - p1[1])];
    }).filter(Boolean);
  }
  drawOverlay();

  view.querySelector('#pgind').textContent = `${page}/${pdf.numPages}`;
  view.querySelector('#pgslider').value = page;
  if (book.lastPage !== page) { book.lastPage = page; dbPut('books', book); }
}

function drawOverlay() {
  const c = view.querySelector('#ink');
  if (!c || !reader) return;
  const ctx = c.getContext('2d');
  const k = reader.scale * (devicePixelRatio || 1);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.lineCap = ctx.lineJoin = 'round';
  const strokes = [...(reader.annots.pages[reader.page] || []), ...(reader.live ? [reader.live] : [])];
  for (const s of strokes) {
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.globalAlpha = s.tool === 'hl' ? 0.35 : 1;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.width;
    ctx.beginPath();
    s.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    if (s.points.length === 1) ctx.lineTo(s.points[0][0] + 0.01, s.points[0][1]);
    ctx.stroke();
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 0.3;
  ctx.fillStyle = HL_COLOR;
  for (const [x, y, w, h] of reader.flashRects || []) ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = 1;
}

// ---------- chapters (PDF outline) ----------
async function openChapters() {
  const { pdf } = reader;
  const outline = await pdf.getOutline();
  if (!outline?.length) { alert('This PDF has no chapter outline.'); return; }
  // ponytail: reuses #pdfhits id so the search-dialog CSS applies; only one dialog is open at a time
  dlg.innerHTML = `<h3>Chapters</h3><div id="pdfhits"></div><button class="cancel">Close</button>`;
  dlg.querySelector('.cancel').onclick = () => dlg.close();
  const list = dlg.querySelector('#pdfhits');
  const flat = [];
  (function walk(items, depth) {
    for (const it of items) {
      flat.push({ title: it.title, dest: it.dest, depth });
      if (it.items?.length) walk(it.items, depth + 1);
    }
  })(outline, 0);
  for (const ch of flat) {
    const b = document.createElement('button');
    b.className = 'hit';
    b.style.paddingLeft = 12 + ch.depth * 16 + 'px';
    b.textContent = ch.title;
    b.onclick = async () => {
      let dest = ch.dest;
      if (typeof dest === 'string') dest = await pdf.getDestination(dest);
      if (!dest?.[0]) return;
      const idx = await pdf.getPageIndex(dest[0]).catch(() => null);
      if (idx === null) return;
      dlg.close();
      reader.page = idx + 1;
      drawPage();
    };
    list.append(b);
  }
  dlg.showModal();
}

// ---------- in-PDF text search ----------
function openPdfSearch() {
  dlg.innerHTML = `
    <h3>Search in PDF</h3>
    <form id="pdfsearch"><input type="search" placeholder="Text to find…" autofocus></form>
    <div id="pdfhits"></div>
    <button class="cancel">Close</button>`;
  dlg.querySelector('.cancel').onclick = () => dlg.close();
  const hits = dlg.querySelector('#pdfhits');
  dlg.querySelector('#pdfsearch').onsubmit = async e => {
    e.preventDefault();
    const q = e.target.querySelector('input').value.trim();
    if (!q) return;
    hits.textContent = 'Searching…';
    const { pdf } = reader;
    const found = [];
    for (let n = 1; n <= pdf.numPages && dlg.open && found.length < 100; n++) {
      if (n % 10 === 0) hits.textContent = `Searching… page ${n}/${pdf.numPages}`;
      const tc = await (await pdf.getPage(n)).getTextContent();
      for (const m of findMatches(tc.items.map(i => i.str), q, 100 - found.length)) {
        found.push({ page: n, ...m });
      }
    }
    if (!dlg.open) return;
    hits.innerHTML = '';
    if (!found.length) { hits.textContent = 'No matches.'; return; }
    for (const f of found) {
      const b = document.createElement('button');
      b.className = 'hit';
      b.innerHTML = '<span class="pg"></span><span class="snip"></span>';
      b.querySelector('.pg').textContent = 'p. ' + f.page;
      b.querySelector('.snip').textContent = f.snippet;
      b.onclick = () => {
        dlg.close();
        reader.flash = { page: f.page, idxs: [f.i] };
        reader.page = f.page;
        drawPage();
      };
      hits.append(b);
    }
  };
  dlg.showModal();
}

// ---------- init ----------
(async () => {
  db = await openDB();
  navigator.storage?.persist?.();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js');
    // when an updated SW takes over, reload so the new version shows on first open
    let hadSW = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadSW) location.reload();
      hadSW = true;
    });
  }
  route();
})();
