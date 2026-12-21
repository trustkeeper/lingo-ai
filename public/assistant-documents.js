const ROOT = '';
const MAX_FILE = 25 * 1024 * 1024;
const MAX_BATCH = 100 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/png','image/jpeg','image/webp','image/gif']);
let active;
let connection;
const folderName = (data, id) => data.folders.find(folder => folder.id === id)?.name || 'Unsorted';

function nodes(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name === 'class') node.className = value;
    else node.setAttribute(name, value);
  }
  node.append(...children);
  return node;
}

function control(label, run, options = {}) {
  const button = nodes('button', { type: 'button', class: 'ad-button' + (options.class ? ' ' + options.class : '') }, options.text || label);
  if (options.text) {
    button.setAttribute('aria-label', label);
    button.title = label;
  }
  if (options.disabled) button.disabled = true;
  button.addEventListener('click', run);
  return button;
}

function safeName(raw, limit = 180) {
  return String(raw).trim().replace(/[\x00-\x1f\x7f/\\]/g, '_').slice(0, limit);
}

function getDatabase() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const open = indexedDB.open('lingo-assistant-documents-v1', 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore('libraries', { keyPath: 'scope' });
        open.result.createObjectStore('blobs');
      };
      open.onsuccess = () => {
        const db = open.result;
        db.onversionchange = () => { db.close(); connection = null; };
        resolve(db);
      };
      open.onerror = () => reject(open.error);
      open.onblocked = () => reject(new Error('Local storage is blocked by another tab.'));
    }).catch(error => { connection = null; throw error; });
  }
  return connection;
}

function emptyLibrary(scope) { return { scope, folders: [], files: [] }; }

async function runLibrary(scope, change) {
  const db = await getDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(change ? ['libraries', 'blobs'] : 'libraries', change ? 'readwrite' : 'readonly');
    const libraries = tx.objectStore('libraries');
    let failure;
    let data;
    const req = libraries.get(scope);
    req.onsuccess = () => {
      data = req.result || emptyLibrary(scope);
      if (!change) return;
      try {
        change(data, tx.objectStore('blobs'));
        libraries.put(data);
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    tx.oncomplete = () => resolve(data);
    tx.onabort = tx.onerror = () => reject(failure || tx.error || req.error || new Error('Local storage unavailable.'));
  });
}

async function readFile(scope, id) {
  const db = await getDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('blobs', 'readonly');
    const req = tx.objectStore('blobs').get([scope, id]);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    tx.onabort = () => reject(tx.error);
  });
}

function isCurrent(ctx) { return active === ctx; }

export function clearDocuments() {
  if (active) closePreview(active);
  const old = active;
  active = undefined;
  const root = old?.host || document.getElementById('assistantDocuments');
  if (root) root.replaceChildren();
}

export async function showDocuments(scope) {
  const host = document.getElementById('assistantDocuments');
  if (!host) return;
  const key = String(scope ?? 'guest');
  const folder = active?.scope === key ? active.folder : ROOT;
  clearDocuments();
  const ctx = { host, scope: key, folder, data: emptyLibrary(key), busy: true, draft: null, status: 'Loading documents…' };
  active = ctx;
  render(ctx);
  try {
    const data = await runLibrary(ctx.scope);
    if (!isCurrent(ctx)) return;
    ctx.data = data;
    ctx.busy = false;
    ctx.status = '';
    if (ctx.folder && !data.folders.some(folder => folder.id === ctx.folder)) ctx.folder = ROOT;
    render(ctx);
  } catch {
    if (!isCurrent(ctx)) return;
    ctx.status = 'Local storage is unavailable in this browser.';
    render(ctx);
  }
}

function tell(ctx, message) {
  if (!isCurrent(ctx)) return;
  ctx.status = message;
  const line = ctx.host.querySelector('.ad-status');
  if (line) line.textContent = message;
}

async function mutate(ctx, edit, message, folderAfter = ctx.folder) {
  if (!isCurrent(ctx) || ctx.busy) return;
  closePreview(ctx);
  ctx.busy = true;
  render(ctx);
  try {
    const data = await runLibrary(ctx.scope, edit);
    if (!isCurrent(ctx)) return;
    ctx.data = data;
    ctx.folder = typeof folderAfter === 'function' ? folderAfter(data) : folderAfter;
    ctx.draft = null;
    ctx.status = message;
  } catch (error) {
    if (!isCurrent(ctx)) return;
    ctx.status = error instanceof Error && error.name === 'Error' ? error.message :
      error?.name === 'QuotaExceededError' ? 'Not enough browser storage. No files were added.' : 'Could not save your change.';
  } finally {
    if (isCurrent(ctx)) { ctx.busy = false; render(ctx); }
  }
}

function startEdit(ctx, draft) {
  if (!isCurrent(ctx) || ctx.busy) return;
  ctx.draft = draft;
  render(ctx);
  ctx.host.querySelector('.ad-editor input, .ad-editor select')?.focus();
}

function validateFolder(data, id) {
  if (id && !data.folders.some(folder => folder.id === id)) throw new Error('This folder no longer exists. Reopen Documents and try again.');
}

function assertFreeFolderName(data, name, except) {
  if (name.toLocaleLowerCase() === 'unsorted' || data.folders.some(folder => folder.id !== except && folder.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    throw new Error('A folder with this name already exists.');
  }
}

function upload(ctx, files) {
  if (!isCurrent(ctx) || ctx.busy) return;
  const selected = Array.from(files);
  if (!selected.length) return;
  if (selected.length > 30 || selected.some(file => file.size > MAX_FILE) ||
      selected.reduce((total, file) => total + file.size, 0) > MAX_BATCH) {
    tell(ctx, 'Choose up to 30 files of at most 25 MB each and 100 MB total.');
    return;
  }
  const folder = ctx.folder;
  void mutate(ctx, (data, blobs) => {
    validateFolder(data, folder);
    for (const file of selected) {
      const id = crypto.randomUUID();
      data.files.push({ id, folder, name: safeName(file.name) || 'Document', type: file.type, size: file.size });
      blobs.put(file, [ctx.scope, id]);
    }
  }, selected.length === 1 ? 'File added to this browser.' : selected.length + ' files added to this browser.');
}

function removeFolder(ctx, folder) {
  const count = ctx.data.files.filter(file => file.folder === folder.id).length;
  if (!confirm(count ? 'Delete “' + folder.name + '”? Its files will be moved to Unsorted, not deleted.' : 'Delete folder “' + folder.name + '”?')) return;
  void mutate(ctx, data => {
    data.folders = data.folders.filter(item => item.id !== folder.id);
    for (const file of data.files) if (file.folder === folder.id) file.folder = ROOT;
  }, count ? 'Folder deleted. Files moved to Unsorted.' : 'Folder deleted.', ROOT);
}

function removeFile(ctx, file) {
  if (!confirm('Delete “' + file.name + '” from this browser?')) return;
  void mutate(ctx, (data, blobs) => {
    data.files = data.files.filter(item => item.id !== file.id);
    blobs.delete([ctx.scope, file.id]);
  }, 'File deleted.');
}

async function downloadFile(ctx, file) {
  try {
    const contents = await readFile(ctx.scope, file.id);
    if (!isCurrent(ctx)) return;
    if (!contents) { tell(ctx, 'This file is no longer available.'); return; }
    // Never open arbitrary HTML/SVG in the application origin.
    const url = URL.createObjectURL(contents.slice(0, contents.size, 'application/octet-stream'));
    const link = nodes('a', { href: url, download: file.name, rel: 'noopener' });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch { tell(ctx, 'Could not download the file.'); }
}

function closePreview(ctx) {
  ctx.previewSeq = (ctx.previewSeq || 0) + 1;
  if (ctx.preview?.url) URL.revokeObjectURL(ctx.preview.url);
  ctx.preview = undefined;
}
function previewable(file) {
  return (file.type === 'text/plain' && file.size <= 1024 * 1024) ||
    (IMAGE_TYPES.has(file.type) && file.size <= 5 * 1024 * 1024);
}
async function previewFile(ctx, file) {
  if (!previewable(file) || !isCurrent(ctx) || ctx.busy) return;
  closePreview(ctx);
  const seq = ctx.previewSeq;
  try {
    const blob = await readFile(ctx.scope, file.id);
    if (!isCurrent(ctx) || seq !== ctx.previewSeq || ctx.busy) return;
    if (!blob) { tell(ctx, 'This file is no longer available.'); return; }
    if (file.type === 'text/plain') {
      const value = await blob.text();
      if (!isCurrent(ctx) || seq !== ctx.previewSeq || ctx.busy) return;
      ctx.preview = { file, value };
    } else {
      // Only a raster <img>, never markup or a browsable user-supplied URL.
      ctx.preview = { file, url: URL.createObjectURL(blob.slice(0, blob.size, file.type)) };
    }
    render(ctx);
    ctx.host.querySelector('.ad-preview button')?.focus();
  } catch { tell(ctx, 'Could not preview this file.'); }
}
function fileSize(bytes) {
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return bytes + ' B';
}

function renderEditor(ctx) {
  const draft = ctx.draft;
  if (!draft) return null;
  let input;
  let label;
  if (draft.kind === 'move') {
    label = 'Move “' + draft.file.name + '” to';
    input = nodes('select', { id: 'ad-edit-input' });
    input.append(nodes('option', { value: ROOT }, 'Unsorted'));
    for (const folder of ctx.data.folders) input.append(nodes('option', { value: folder.id }, folder.name));
    input.value = draft.value ?? draft.file.folder;
  } else {
    label = draft.kind === 'rename-file' ? 'File name' : 'Folder name';
    input = nodes('input', { id: 'ad-edit-input', maxlength: draft.kind === 'rename-file' ? '180' : '60', required: '', autocomplete: 'off' });
    input.value = draft.value ?? draft.file?.name ?? draft.folder?.name ?? '';
  }
  input.disabled = ctx.busy;
  const save = nodes('button', { type: 'submit', class: 'ad-button ad-primary' }, draft.kind === 'move' ? 'Move file' : 'Save');
  save.disabled = ctx.busy;
  const cancel = control('Cancel', () => { ctx.draft = null; render(ctx); }, {disabled:ctx.busy});
  const form = nodes('form', { class: 'ad-editor' },
    nodes('label', { for: input.id }, label), input, save, cancel);
  form.addEventListener('submit', event => {
    event.preventDefault();
    draft.value = input.value;
    if (draft.kind === 'move') {
      const dest = input.value;
      if (dest === draft.file.folder) { ctx.draft = null; render(ctx); return; }
      void mutate(ctx, data => {
        validateFolder(data, dest);
        const item = data.files.find(file => file.id === draft.file.id);
        if (!item) throw new Error('This file no longer exists.');
        item.folder = dest;
      }, 'File moved to ' + folderName(ctx.data, dest) + '.', dest);
      return;
    }
    const name = safeName(input.value, draft.kind === 'rename-file' ? 180 : 60);
    if (!name || name === '.' || name === '..') { tell(ctx, 'Enter a name.'); return; }
    if (draft.kind === 'rename-file') {
      void mutate(ctx, data => {
        const item = data.files.find(file => file.id === draft.file.id);
        if (!item) throw new Error('This file no longer exists.');
        item.name = name;
      }, 'File renamed.');
    } else if (draft.kind === 'rename-folder') {
      void mutate(ctx, data => {
        assertFreeFolderName(data, name, draft.folder.id);
        const folder = data.folders.find(item => item.id === draft.folder.id);
        if (!folder) throw new Error('This folder no longer exists.');
        folder.name = name;
      }, 'Folder renamed.');
    } else {
      const id = crypto.randomUUID();
      void mutate(ctx, data => {
        assertFreeFolderName(data, name);
        data.folders.push({ id, name });
      }, 'Folder created.', id);
    }
  });
  return form;
}

function render(ctx) {
  if (!isCurrent(ctx)) return;
  const { host, busy, data } = ctx;
  const files = data.files.filter(file => file.folder === ctx.folder);
  const selected = data.folders.find(folder => folder.id === ctx.folder);
  const fileInput = nodes('input', { type: 'file', multiple: '', hidden: '', 'aria-label': 'Add files to ' + folderName(data, ctx.folder) });
  fileInput.disabled = busy;
  fileInput.addEventListener('change', () => upload(ctx, fileInput.files));
  const folderList = nodes('div', { class: 'ad-folder-list', role: 'group', 'aria-label': 'Folders' });
  for (const folder of [{ id: ROOT, name: 'Unsorted' }, ...data.folders]) {
    const count = data.files.filter(file => file.folder === folder.id).length;
    const tab = control(folder.name, () => {
      if (!isCurrent(ctx)) return;
      closePreview(ctx);
      ctx.folder = folder.id;
      ctx.draft = null;
      ctx.status = '';
      render(ctx);
      for (const target of ctx.host.querySelectorAll('.ad-folder')) if (target.dataset.folder === folder.id) target.focus();
    }, { class: 'ad-folder', disabled: busy });
    tab.setAttribute('aria-pressed', String(folder.id === ctx.folder));
    tab.dataset.folder = folder.id;
    tab.replaceChildren(nodes('span', {}, folder.name), nodes('small', { 'aria-label': count + ' files' }, String(count)));
    folderList.append(tab);
  }
  const folders = nodes('aside', { class: 'ad-folders' },
    nodes('div', { class: 'ad-header' }, nodes('h2', {}, 'Folders'), control('New folder', () => startEdit(ctx, { kind:'new-folder' }), { disabled:busy, class:'ad-primary' })),
    folderList);
  const actions = nodes('div', { class: 'ad-actions' }, control('Add files', () => fileInput.click(), { disabled:busy, class:'ad-primary' }));
  if (selected) {
    actions.append(
      control('Rename folder', () => startEdit(ctx, {kind:'rename-folder',folder:selected}), {text:'✎', disabled:busy}),
      control('Delete folder', () => removeFolder(ctx, selected), {text:'🗑', class:'ad-danger', disabled:busy}));
  }
  const list = nodes('ul', { class: 'ad-files', 'aria-label': 'Files' });
  for (const file of files) {
    list.append(nodes('li', { class: 'ad-file' },
      nodes('div', { class: 'ad-filename' }, nodes('strong', {}, file.name), nodes('small', {}, fileSize(file.size))),
      nodes('div', { class:'ad-actions' },
        ...(previewable(file) ? [control('Preview ' + file.name, () => previewFile(ctx, file), {text:'⊙', disabled:busy})] : []),
        control('Download ' + file.name, () => downloadFile(ctx, file), {text:'↓', disabled:busy}),
        control('Rename ' + file.name, () => startEdit(ctx, {kind:'rename-file',file}), {text:'✎', disabled:busy}),
        control('Move ' + file.name, () => startEdit(ctx, {kind:'move',file}), {text:'↪', disabled:busy || !data.folders.length}),
        control('Delete ' + file.name, () => removeFile(ctx, file), {text:'🗑', class:'ad-danger', disabled:busy}))));
  }
  const content = nodes('section', { class:'ad-content' }, nodes('div', { class:'ad-header' }, nodes('h2', {}, folderName(data, ctx.folder)), actions), fileInput);
  const editor = renderEditor(ctx);
  if (editor) content.append(editor);
  if (ctx.preview) {
    const preview = ctx.preview;
    content.append(nodes('section', { class:'ad-preview', 'aria-label':'File preview' },
      nodes('div', { class:'ad-header' }, nodes('h2', {}, preview.file.name), control('Close preview', () => { closePreview(ctx); render(ctx); })),
      preview.url ? nodes('img', { src:preview.url, alt:preview.file.name }) : nodes('pre', {}, preview.value)));
  }
  content.append(files.length ? list : nodes('p', { class:'ad-empty' }, 'No files in this folder yet.'));
  host.replaceChildren(
    nodes('p', { class:'ad-local' }, 'Documents stay in this browser. Download a separate copy before clearing site data or switching devices.'),
    nodes('div', { class:'ad-layout' }, folders, content),
    nodes('p', { role:'status', class:'ad-status' }, ctx.status || '')
  );
}
