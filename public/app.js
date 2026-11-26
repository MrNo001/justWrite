const $ = (id) => document.getElementById(id);
const editor = $('editor');
const statusEl = $('status');
const drawer = $('drawer');
const filesBtn = $('files-btn');
const themeBtn = $('theme-btn');
const list = $('file-list');

// The file in the editor. `saved` is its text as last loaded or saved,
// which is how we know whether there are unsaved changes.
const doc = { id: null, version: null, updatedAt: null, saved: '' };
let saving = false;

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const when = (iso) => dateFormat.format(new Date(iso));
const isDirty = () => editor.value !== doc.saved;

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) {
    location.replace('/login');
    throw new Error('Logged out');
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error || res.statusText);
    err.status = res.status;
    throw err;
  }
  return data;
}

function showStatus(text) {
  statusEl.textContent = text;
}

function refreshStatus() {
  if (isDirty()) showStatus('Unsaved');
  else if (doc.updatedAt) showStatus(`Saved ${when(doc.updatedAt)}`);
  else showStatus('');
}

function load(file) {
  doc.id = file?.id ?? null;
  doc.version = file?.version ?? null;
  doc.updatedAt = file?.updatedAt ?? null;
  editor.value = file?.content ?? '';
  doc.saved = editor.value;
  refreshStatus();
  editor.focus();
  // Pick up where you left off: cursor at the end of the text.
  editor.setSelectionRange(editor.value.length, editor.value.length);
  editor.scrollTop = editor.scrollHeight;
}

async function openFile(id) {
  load(await api('GET', `/api/files/${encodeURIComponent(id)}`));
}

async function save() {
  if (saving) return;
  const content = editor.value;
  if (!doc.id && !content.trim()) return;
  saving = true;
  showStatus('Saving…');
  let conflict = false;
  try {
    const meta = doc.id
      ? await api('PUT', `/api/files/${doc.id}`, { content, version: doc.version })
      : await api('POST', '/api/files', { content });
    Object.assign(doc, { id: meta.id, version: meta.version, updatedAt: meta.updatedAt, saved: content });
    refreshStatus();
    if (!drawer.hidden) renderList().catch(() => {});
  } catch (err) {
    if (err.status === 409) conflict = true;
    else showStatus(`Not saved: ${err.message}`);
  } finally {
    saving = false;
  }
  if (!conflict) return;
  const asNew = confirm(
    'This file was saved somewhere else (another tab or device) after you opened it.\n\n' +
      'OK saves your text as a new file. Cancel keeps editing without saving.',
  );
  if (!asNew) {
    showStatus('Not saved: changed elsewhere');
    return;
  }
  Object.assign(doc, { id: null, version: null });
  return save();
}

// ---- Files drawer ----

async function renderList() {
  const files = await api('GET', '/api/files');
  if (!files.length) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = 'Nothing saved yet.';
    list.replaceChildren(empty);
    return;
  }
  list.replaceChildren(
    ...files.map((file) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = file.id === doc.id ? 'file current' : 'file';
      const title = document.createElement('span');
      title.className = 'title';
      title.textContent = file.title;
      const meta = document.createElement('span');
      meta.className = 'meta';
      meta.textContent = `Edited ${when(file.updatedAt)} · Created ${when(file.createdAt)}`;
      button.append(title, meta);
      button.addEventListener('click', () => switchTo(() => openFile(file.id)));
      item.append(button);
      return item;
    }),
  );
}

function openDrawer() {
  drawer.hidden = false;
  filesBtn.setAttribute('aria-expanded', 'true');
  renderList().catch((err) => showStatus(err.message));
  $('close-btn').focus();
}

function closeDrawer() {
  if (drawer.hidden) return;
  drawer.hidden = true;
  filesBtn.setAttribute('aria-expanded', 'false');
  editor.focus();
}

async function switchTo(action) {
  if (isDirty() && !confirm('You have unsaved changes. Discard them?')) return;
  closeDrawer();
  try {
    await action();
  } catch (err) {
    showStatus(err.message);
  }
}

// ---- Theme (the "hidden" option lives in the drawer) ----

function applyTheme(theme) {
  if (theme === 'dark') document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
  themeBtn.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
}

themeBtn.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  try {
    localStorage.setItem('jw-theme', next);
  } catch {
    // Storage blocked: the choice lasts until the page closes.
  }
});

// ---- Wiring ----

filesBtn.addEventListener('click', () => (drawer.hidden ? openDrawer() : closeDrawer()));
$('close-btn').addEventListener('click', closeDrawer);
$('page').addEventListener('pointerdown', closeDrawer);
$('save-btn').addEventListener('click', save);
$('new-btn').addEventListener('click', () => switchTo(async () => load(null)));
$('logout-btn').addEventListener('click', () =>
  switchTo(async () => {
    await api('POST', '/api/logout', {});
    location.replace('/login');
  }),
);

let lastInput = 0;
editor.addEventListener('input', () => {
  lastInput = performance.now();
  document.body.classList.add('typing');
  refreshStatus();
});
document.addEventListener('pointermove', () => document.body.classList.remove('typing'));

// The scrollbar shows only while you scroll, or when the pointer is at the
// right edge so you can grab it. Typing that pushes the text up doesn't count.
let scrollbarTimer;
function showScrollbar() {
  editor.classList.add('scrolling');
  clearTimeout(scrollbarTimer);
  scrollbarTimer = setTimeout(() => editor.classList.remove('scrolling'), 900);
}
editor.addEventListener('scroll', () => {
  if (performance.now() - lastInput > 150) showScrollbar();
}, { passive: true });
editor.addEventListener('pointermove', (event) => {
  if (event.clientX > editor.getBoundingClientRect().right - 24) showScrollbar();
});

window.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    save();
  } else if (event.key === 'Escape') {
    closeDrawer();
  }
});

window.addEventListener('beforeunload', (event) => {
  if (isDirty()) event.preventDefault();
});

// ---- Start: open the file you edited most recently ----

applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
try {
  const files = await api('GET', '/api/files');
  if (files.length) await openFile(files[0].id);
  else load(null);
} catch (err) {
  showStatus(err.message);
}
