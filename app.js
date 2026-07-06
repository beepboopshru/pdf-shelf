import { getDocument, GlobalWorkerOptions } from './vendor/pdf.min.mjs';
import { uid, titleFromFilename, matchesQuery, fmtSize, parseTags } from './util.js';

GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';

const view = document.getElementById('view');
const topbar = document.getElementById('topbar');
const dlg = document.getElementById('dlg');
const filepick = document.getElementById('filepick');

// ---------- IndexedDB ----------
let db;
function openDB() {
  return new Promise((res, rej) => {
    const req = indexedDB.open('pdfshelf', 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore('libraries', { keyPath: 'id' });
      d.createObjectStore('books', { keyPath: 'id' }).createIndex('libraryId', 'libraryId');
      d.createObjectStore('files', { keyPath: 'id' });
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
  if (reader) { reader.task.destroy(); reader = null; }
  const [, seg, id] = location.hash.split('/');
  if (seg === 'lib') renderLibrary(id);
  else if (seg === 'read') renderReader(id);
  else renderHome();
}
window.addEventListener('hashchange', route);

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

  topbar.innerHTML = '<h1>📚 PDF Shelf</h1><button id="newlib">+ Library</button>';
  topbar.querySelector('#newlib').onclick = async () => {
    const name = prompt('Library name:');
    if (!name?.trim()) return;
    await dbPut('libraries', { id: uid(), name: name.trim(), createdAt: Date.now() });
    route();
  };

  view.innerHTML = `
    <input id="search" type="search" placeholder="Search all books by title or #tag…">
    <div id="results"></div>
    <div id="shelves"></div>`;
  const results = view.querySelector('#results');
  const shelves = view.querySelector('#shelves');

  const favs = books.filter(b => b.favorite);
  if (favs.length) {
    shelves.innerHTML = '<h2>★ Favorites</h2>';
    const row = document.createElement('div');
    row.className = 'booklist';
    favs.forEach(b => row.append(bookCard(b, libName(b.libraryId))));
    shelves.append(row);
  }

  const grid = document.createElement('div');
  grid.className = 'libgrid';
  shelves.appendChild(document.createElement('h2')).textContent = 'Libraries';
  if (!libs.length) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'No libraries yet. Tap “+ Library” to create one (e.g. Textbooks, Fiction, Papers).';
    shelves.append(p);
  }
  for (const lib of libs) {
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
          for (const b of inLib) { await dbDel('books', b.id); await dbDel('files', b.id); }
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
    hits.forEach(b => results.append(bookCard(b, libName(b.libraryId))));
  };
}

// ---------- library ----------
async function renderLibrary(libId) {
  const lib = await dbGet('libraries', libId);
  if (!lib) { location.hash = '#/'; return; }
  const books = await booksIn(libId);

  topbar.innerHTML = '<button id="back">‹</button><h1></h1><button id="add">+ Add PDFs</button>';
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
  const list = document.createElement('div');
  list.className = 'booklist';
  books.sort((a, b) => a.title.localeCompare(b.title)).forEach(b => list.append(bookCard(b)));
  view.append(list);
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
      route();
    }],
  ]);
}

async function exportBook(b) {
  const rec = await dbGet('files', b.id);
  if (!rec) { alert('File missing.'); return; }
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
// ponytail: buttons + slider only; add swipe gestures if paging feels slow.
async function renderReader(id) {
  const book = await dbGet('books', id);
  const rec = await dbGet('files', id);
  if (!book || !rec) { location.hash = '#/'; return; }

  topbar.innerHTML = '<button id="back">‹</button><h1></h1><span id="pgind"></span>';
  topbar.querySelector('h1').textContent = book.title;
  topbar.querySelector('#back').onclick = () => { location.hash = `#/lib/${book.libraryId}`; };

  view.innerHTML = `
    <div id="pagewrap"><canvas id="page"></canvas></div>
    <div id="readerbar">
      <button id="prev">‹</button>
      <input id="pgslider" type="range" min="1" value="1">
      <button id="next">›</button>
      <button id="zout">−</button>
      <button id="zin">+</button>
    </div>`;

  const task = getDocument({ data: await rec.blob.arrayBuffer() });
  const pdf = await task.promise;
  reader = { task, pdf, book, page: Math.min(book.lastPage || 1, pdf.numPages), scale: 0 };

  const slider = view.querySelector('#pgslider');
  slider.max = pdf.numPages;
  slider.onchange = () => { reader.page = +slider.value; drawPage(); };
  view.querySelector('#prev').onclick = () => { if (reader.page > 1) { reader.page--; drawPage(); } };
  view.querySelector('#next').onclick = () => { if (reader.page < pdf.numPages) { reader.page++; drawPage(); } };
  view.querySelector('#zin').onclick = () => { reader.scale = Math.min(6, reader.scale * 1.25); drawPage(); };
  view.querySelector('#zout').onclick = () => { reader.scale = Math.max(0.3, reader.scale * 0.8); drawPage(); };
  drawPage();
}

async function drawPage() {
  const { pdf, book, page } = reader;
  const p = await pdf.getPage(page);
  if (!reader.scale) reader.scale = (view.clientWidth - 12) / p.getViewport({ scale: 1 }).width;
  const dpr = devicePixelRatio || 1;
  const vp = p.getViewport({ scale: reader.scale * dpr });
  const canvas = view.querySelector('#page');
  canvas.width = vp.width;
  canvas.height = vp.height;
  canvas.style.width = vp.width / dpr + 'px';
  await p.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  topbar.querySelector('#pgind').textContent = `${page}/${pdf.numPages}`;
  view.querySelector('#pgslider').value = page;
  if (book.lastPage !== page) { book.lastPage = page; dbPut('books', book); }
}

// ---------- init ----------
(async () => {
  db = await openDB();
  navigator.storage?.persist?.();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js');
  route();
})();
