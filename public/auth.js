
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { showDocuments, clearDocuments } from '/assistant-documents.js?rev=4';
import { mountRateAnalysis } from '/rate-analysis.js?rev=3';

const overlay = document.getElementById('authOverlay');
const authMessage = document.getElementById('authMessage');
const loginForm = document.getElementById('loginForm');
const privateView = document.getElementById('privateView');
const publicShell = document.querySelector('.app-shell');
const publicMain = document.querySelector('.main-area');
const workspaceNav = document.querySelector('[data-view="private"]');
const workspaceSubnav = document.getElementById('workspaceSubnav');
const translatorNav = document.querySelector('[data-view="translator"]');
const authState = document.getElementById('authState');
const logoutButton = document.getElementById('logoutButton');
const workspaceSignIn = document.getElementById('workspaceSignIn');
const publicSignInButton = document.getElementById('openAuth');
const workspaceContent = document.getElementById('privateContent');
const rateScreen = document.getElementById('rateAnalysisScreen');
const rateMount = document.getElementById('rateAnalysisMount');
let rateController = null;
let rateGeneration = 0;
let returnToRatesAfterLogin = false;
const logisticsScreen = document.getElementById('logisticsScreen');
const spamExScreen = document.getElementById('spamExScreen');
const spamExList = document.getElementById('spamExList');
const spamExState = document.getElementById('spamExState');
const noteForm = document.getElementById('noteForm');
const notesList = document.getElementById('notesList');
const notesState = document.getElementById('notesState');
const toast = document.getElementById('toast');

let supabase = null;
let currentSession = null;
let notes = [];
let editingId = null;
let autosaveTimer = null;
let autosaveInFlight = false;
let autosaveDirty = false;
let editorGeneration = 0;

let spamExOffers = [];
let spamExFilter = 'all';
let spamExDuplicates = 0;
let spamExBusy = false;

const ROUTE_PROFILES = {
  'paryz-powrot': 'paryż na powrót',
  'paris-dol': 'paris → doł',
  'comeback': 'comeback',
  'fr-benelux-es': 'fr góra + benelux → es',
  'fr62-kabo': 'fr62area → KABO',
  'dol-gora': 'DOL → GORA',
  'fr-europe': 'FR → EUROPE',
  'fr62-europe': 'FR62area → EUROPE',
  'fr-it': 'FR → IT'
};

function showMessage(message, isError = false) {
  authMessage.textContent = message;
  authMessage.classList.toggle('error', isError);
}

function notify(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => toast.classList.remove('show'), 2600);
}

function openLogin() {
  overlay.hidden = false;
  document.getElementById('loginEmail').focus();
}

function closeLogin() {
  returnToRatesAfterLogin=false;
  overlay.hidden = true;
}

let workspaceCloseTimer;
function discloseWorkspace(open){
  clearTimeout(workspaceCloseTimer);workspaceNav.setAttribute('aria-expanded',String(open));
  if(open){workspaceSubnav.hidden=false;workspaceSubnav.classList.remove('closing');workspaceSubnav.inert=false;}
  else{if(workspaceSubnav.hidden)return;workspaceSubnav.inert=true;workspaceSubnav.classList.add('closing');workspaceCloseTimer=setTimeout(()=>{workspaceSubnav.hidden=true;workspaceSubnav.classList.remove('closing');},window.matchMedia('(prefers-reduced-motion: reduce)').matches?0:180);}
}
function showPrivateView() {
  closeRateAnalysis();
  publicShell.hidden = false;
  publicMain.hidden = true;
  privateView.hidden = false;
  publicShell.classList.add('workspace-mode');
  workspaceContent.hidden = false;
  logisticsScreen.hidden = true;
  spamExScreen.hidden = true;
  workspaceNav.classList.add('active');
  discloseWorkspace(true);
  translatorNav.classList.remove('active');
  renderAuthenticatedState();
  window.scrollTo(0, 0);
}

function showPublicView() {
  closeRateAnalysis();
  privateView.hidden = true;
  publicMain.hidden = false;
  publicShell.classList.remove('workspace-mode');
  workspaceNav.classList.remove('active');
  discloseWorkspace(false);
  translatorNav.classList.add('active');
  window.scrollTo(0, 0);
}

function showLogistics() {
  closeRateAnalysis();
  workspaceContent.hidden = true;
  spamExScreen.hidden = true;
  logisticsScreen.hidden = false;
  renderAuthenticatedState();
  window.scrollTo(0, 0);
  setAssistantView(assistantView, {force:true});
}

function showWorkspace() {
  closeRateAnalysis();
  logisticsScreen.hidden = true;
  spamExScreen.hidden = true;
  workspaceContent.hidden = false;
  closeEditor();
  window.scrollTo(0, 0);
}

function closeRateAnalysis() {
  rateGeneration++;
  rateController?.dispose?.();
  rateController = null;
  rateScreen.hidden = true;
  rateMount.replaceChildren();
}
function showRateAnalysis() {
  if (privateView.hidden) showPrivateView();
  closeRateAnalysis();
  workspaceContent.hidden = true;
  logisticsScreen.hidden = true;
  spamExScreen.hidden = true;
  rateScreen.hidden = false;
  window.scrollTo(0,0);
  const userId = currentSession?.user?.id;
  const guest = document.getElementById('rateGuest');
  guest.hidden = Boolean(userId && supabase);
  if (!guest.hidden) return;
  const generation = rateGeneration;
  rateController = mountRateAnalysis({root:rateMount,supabase,userId,token:()=>currentSession?.access_token||'',
    isCurrent:()=>generation===rateGeneration && currentSession?.user?.id===userId && !rateScreen.hidden && !privateView.hidden});
}

// Supabase configuration
try {
  const configResponse = await fetch('/api/auth-config', {
    headers: { Accept: 'application/json' }
  });

  const config = await configResponse.json();

  if (configResponse.ok && config.supabaseUrl && config.supabaseAnonKey) {
    supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    });

    const { data: { session } } = await supabase.auth.getSession();
    currentSession = session;

    supabase.auth.onAuthStateChange((_event, sessionNow) => {
      const previous = currentSession?.user?.id;
      currentSession = sessionNow;
      renderAuthenticatedState();
      if (previous !== currentSession?.user?.id) {
        clearScopedNotes();
        if (!privateView.hidden && !rateScreen.hidden) showRateAnalysis();
        if (!privateView.hidden && !logisticsScreen.hidden) setAssistantView(assistantView, {force:true});
      }

      if (sessionNow && !privateView.hidden && !spamExScreen.hidden) {
        loadSpamEX();
      }
    });
  }
} catch (error) {
  console.error('Auth configuration unavailable:', error);
}

function updatePublicSignInButton() {
  if (publicSignInButton) {
    publicSignInButton.hidden = Boolean(currentSession?.user);
  }
}

function renderAuthenticatedState() {
  updatePublicSignInButton();
  workspaceSignIn.hidden = Boolean(currentSession?.user);
  document.getElementById('workspaceLead').textContent = currentSession?.user
    ? 'Your account workspace. Saved entries are private to your account.'
    : 'Open Assistant with no password. Guest entries stay in this browser. Sign in for your saved workspace.';
  document.getElementById('assistantStorage').textContent = currentSession?.user
    ? 'Private notes and templates. Drag templates to reorder or change category.'
    : 'Guest mode. Entries stay in this browser; no password is needed.';

  if (currentSession?.user) {
    authState.textContent =
      `Signed in as ${currentSession.user.email}. Workspace connected.`;
    authState.classList.add('authenticated');
    logoutButton.hidden = false;
  } else {
    authState.textContent = 'Guest workspace. Your private saved entries still require sign-in.';
    authState.classList.remove('authenticated');
    logoutButton.hidden = true;
  }
}

function escapeText(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

function formatDate(value) {
  if (!value) return '';

  return new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(new Date(value));
}

// ======================================================
// NOTES AND MESSAGE TEMPLATES
// ======================================================

const guestStorageKey = 'lingo-assistant-guest-v1';
const categoryDefaults = ['Carrier', 'Customer', 'Others'];
let draggingTemplate = null;
let movingEntry = false;
let loadSequence = 0;
let loadPending = false;
let assistantView = 'entries';

function assistantScope() {
  return currentSession?.user?.id || 'guest';
}
function readLocalArray(key) {
  try {
    const data = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(data) ? data : [];
  } catch { return []; }
}
function writeGuest(entries) {
  localStorage.setItem(guestStorageKey, JSON.stringify(entries));
}
function templateOrderKey() { return 'lingo-template-order-v1:' + assistantScope(); }
function noteCategory(item) {
  const name = String(item.category || '').trim();
  if (item.kind !== 'template') return name || 'Uncategorised';
  const low = name.toLowerCase();
  if (['carrier','career','carriers','carrier reply','carrier replies'].includes(low)) return categoryDefaults[0];
  if (['client','clients','customer','customers','client reply','client replies','customer reply','customer replies'].includes(low)) return categoryDefaults[1];
  if (!name || ['uncategorised','uncategorized','other','others','other templates'].includes(low)) return categoryDefaults[2];
  return name;
}
const assistantKinds = ['template', 'note'];
const activeCategories = { template: 'Carrier', note: 'Uncategorised' };
const categoryEditing = { template: null, note: null };
const fallbackCategory = kind => kind === 'template' ? 'Others' : 'Uncategorised';
const itemKind = item => item.kind === 'template' ? 'template' : 'note';
const kindName = kind => kind === 'template' ? 'template' : 'note';
const pane = kind => notesList.querySelector(`.assistant-column[data-entry-kind="${kind}"]`);
const currentPanel = el => el.closest('.assistant-column')?.dataset.entryKind;

function categoryConfigKey(kind) { return `lingo-${kind}-categories-v1:${assistantScope()}`; }
function categoryConfig(kind) {
  return readLocalArray(categoryConfigKey(kind)).filter(item => item && typeof item.key === 'string' && typeof item.label === 'string');
}
function categoryLabel(key, kind = 'template') {
  return categoryConfig(kind).find(item => item.key === key && !item.deleted)?.label || key;
}
function categoryKeys(kind) {
  const config = categoryConfig(kind);
  const defaultKeys = kind === 'template' ? categoryDefaults : [fallbackCategory(kind)];
  const hidden = new Set(config.filter(item => item.deleted).map(item => item.key));
  return [...new Set([
    ...defaultKeys.filter(key => !hidden.has(key) || key === fallbackCategory(kind)),
    ...config.filter(item => !item.deleted).map(item => item.key),
    ...notes.filter(item => itemKind(item) === kind).map(noteCategory)
  ])];
}
function templateCategories() { return categoryKeys('template'); }

function setupAssistantColumns() {
  notesList.innerHTML = assistantKinds.map(kind => {
    const title = kind === 'template' ? 'Templates' : 'Notes';
    return `
    <section class="assistant-column" data-entry-kind="${kind}" aria-label="${title}">
      <header class="assistant-column-heading"><h2>${title}</h2><button type="button" class="primary-action" data-column-action="new">＋ New ${kindName(kind)}</button></header>
      <div class="template-categories">
        <div class="template-category-tabs" role="group" aria-label="${title} categories"></div>
        <div class="category-tools">
          <button type="button" class="small-action" data-column-action="category-add">＋ Category</button>
          <button type="button" class="small-action" data-column-action="category-rename" title="Rename category" aria-label="Rename category">✎</button>
          <button type="button" class="small-action danger-icon" data-column-action="category-delete" title="Delete category" aria-label="Delete category">🗑</button>
        </div>
        <form class="category-edit" hidden>
          <label for="assistant-category-name-${kind}">Category name</label>
          <input id="assistant-category-name-${kind}" maxlength="60" required>
          <button class="primary-action" type="submit">Save</button>
          <button type="button" class="secondary-action" data-column-action="category-cancel">Cancel</button>
        </form>
      </div>
      <div class="notes-toolbar">
        <input class="notes-search" type="search" placeholder="Search ${title.toLowerCase()}…" aria-label="Search ${title.toLowerCase()}">
      </div>
      <div class="notes-list column-results"></div>
    </section>`;
  }).join('');
}
function updateCategoryBar(kind, categories) {
  const column = pane(kind);
  if (!categories.includes(activeCategories[kind])) activeCategories[kind] = categories[0];
  const tabs = column.querySelector('.template-category-tabs');
  const html = categories.map(key =>
    `<button class="note-tab${key === activeCategories[kind] ? ' active' : ''}" type="button" aria-pressed="${key === activeCategories[kind]}" data-category="${escapeText(key)}">${escapeText(categoryLabel(key, kind))}</button>`
  ).join('');
  if (tabs.innerHTML !== html) tabs.innerHTML = html;
  const remove = column.querySelector('[data-column-action=category-delete]');
  remove.disabled = activeCategories[kind] === fallbackCategory(kind);
  remove.title = remove.disabled ? 'This category keeps entries from deleted categories' : 'Delete category';
}
function updateEditorCategories(kind) {
  document.getElementById('assistantCategories').innerHTML = categoryKeys(kind)
    .map(key => `<option value="${escapeText(categoryLabel(key, kind))}"></option>`).join('');
}
function showCategoryEditor(kind, key = null) {
  categoryEditing[kind] = key;
  const form = pane(kind).querySelector('.category-edit');
  const input = form.querySelector('input');
  input.value = key ? categoryLabel(key, kind) : '';
  form.hidden = false;
  input.focus();
  input.select();
}
function saveCategory(event) {
  const kind = currentPanel(event.target);
  const label = event.target.querySelector('input').value.trim();
  if (!label || !kind) return;
  const previous = categoryEditing[kind];
  const keys = categoryKeys(kind);
  const normalized = label.toLocaleLowerCase('en-GB');
  if (keys.some(key => key !== previous &&
    (categoryLabel(key, kind).toLocaleLowerCase('en-GB') === normalized || key.toLocaleLowerCase('en-GB') === normalized))) {
    return notify('A category with this name already exists.');
  }
  const key = previous || noteCategory({kind, category:label});
  if (!previous && keys.includes(key)) return notify('This name is already used by another category.');
  try {
    localStorage.setItem(categoryConfigKey(kind), JSON.stringify([...categoryConfig(kind).filter(item => item.key !== key), { key, label }]));
    activeCategories[kind] = key;
    event.target.hidden = true;
    renderNotes();
  } catch { notify('Could not save this category in the browser.'); }
}
async function removeCategory(kind) {
  const key = activeCategories[kind];
  const fallback = fallbackCategory(kind);
  if (!key || key === fallback || movingEntry || loadPending) return;
  if (!noteForm.hidden) return notify('Close the entry editor before deleting a category.');
  const scope = assistantScope();
  const storageKey = categoryConfigKey(kind);
  const label = categoryLabel(key, kind);
  const destination = categoryLabel(fallback, kind);
  const items = notes.filter(item => itemKind(item) === kind && noteCategory(item) === key);
  const text = items.length ? `Delete “${label}”? Its ${items.length} entries will move to “${destination}”. No entries will be deleted.` : `Delete the empty category “${label}”?`;
  if (!confirm(text)) return;
  movingEntry = true;
  try {
    const ids = new Set(items.map(item => item.id));
    if (ids.size && scope === 'guest') {
      writeGuest(readLocalArray(guestStorageKey).map(item => ids.has(item.id) ? {...item, category:fallback} : item));
    } else if (ids.size) {
      if (!supabase) throw new Error('Workspace not connected');
      const list = [...ids];
      for (let i = 0; i < list.length; i += 50) {
        if (scope !== assistantScope()) return;
        const {error} = await supabase.from('notes').update({category:fallback}).eq('user_id',scope).in('id',list.slice(i,i+50));
        if (error) throw error;
      }
    }
    if (scope !== assistantScope()) return;
    localStorage.setItem(storageKey, JSON.stringify([...categoryConfig(kind).filter(item => item.key !== key), { key, label, deleted:true }]));
    activeCategories[kind] = fallback;
    pane(kind).querySelector('.category-edit').hidden = true;
    notify(items.length ? `Category deleted. Entries moved to “${destination}”.` : 'Category deleted.');
  } catch { notify('Could not finish deleting the category. No entries were deleted.'); }
  finally { movingEntry = false; if (scope === assistantScope()) await loadNotes(); }
}

function sortedEntries(entries) {
  const ranks = new Map(readLocalArray(templateOrderKey()).map((id, rank) => [id, rank]));
  return [...entries].sort((a, b) => {
    const byPin = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (byPin) return byPin;
    const fallback = new Date(b.updated_at) - new Date(a.updated_at);
    if (a.kind !== 'template' || b.kind !== 'template') return fallback;
    return (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity) || fallback;
  });
}
function noteCard(item, categories = []) {
  const kind = itemKind(item);
  const template = kind === 'template';
  const category = noteCategory(item);
  const title = escapeText(item.title);
  return `
    <article class="note-card" data-id="${escapeText(item.id)}" data-pinned="${Boolean(item.pinned)}"${template ? ' draggable="true"' : ''}>
      <div class="note-card-top">
        <div>
          <h3>${title}</h3>
          <div class="note-meta">

            <span class="note-date">${escapeText(formatDate(item.updated_at))}</span>
          </div>
        </div>
        <div class="note-card-actions">
          <button class="small-action" data-action="pin" type="button" aria-pressed="${Boolean(item.pinned)}" title="${item.pinned ? 'Remove this entry from the top of the list' : 'Keep this entry at the top of this list'}">${item.pinned ? '★ Unpin' : '☆ Pin'}</button>
          <button class="small-action" data-action="copy" type="button">Copy</button>
          <button class="small-action note-icon" data-action="edit" type="button" title="Edit entry" aria-label="Edit ${title}">✎</button>
          <button class="small-action note-icon danger-icon" data-action="delete" type="button" title="Delete entry" aria-label="Delete ${title}">🗑</button>
          ${template ? `<button class="small-action" data-action="up" type="button" aria-label="Move ${title} up">↑</button>
          <button class="small-action" data-action="down" type="button" aria-label="Move ${title} down">↓</button>` : ''}
          ${categories.length > 1 ? `<select class="note-move" aria-label="Move ${title} to category"><option value="">Move to…</option>${categories.filter(x => x !== category).map(name => `<option value="${escapeText(name)}">${escapeText(categoryLabel(name, kind))}</option>`).join('')}</select>` : ''}
        </div>
      </div>
      <p class="note-body">${escapeText(item.body)}</p>
    </article>
  `;
}
function renderNotes() {
  if (!pane('template')) setupAssistantColumns();
  for (const kind of assistantKinds) {
    const column = pane(kind);
    const query = column.querySelector('.notes-search').value.trim().toLocaleLowerCase('en-GB');
    const categories = categoryKeys(kind);
    updateCategoryBar(kind, categories);
    const entries = sortedEntries(notes.filter(item => itemKind(item) === kind && (
      query ? `${item.title} ${item.body} ${categoryLabel(noteCategory(item), kind)}`.toLocaleLowerCase('en-GB').includes(query)
        : noteCategory(item) === activeCategories[kind]
    )));
    const displayed = query ? categories.filter(key => entries.some(item => noteCategory(item) === key)) : [activeCategories[kind]];
    const results = column.querySelector('.column-results');
    if (!displayed.length) {
      results.innerHTML = '<p class="notes-state">No entries match your search.</p>';
      continue;
    }
    results.innerHTML = displayed.map(key => {
      const cards = entries.filter(item => noteCategory(item) === key);
      return `<section class="note-group" data-category="${escapeText(key)}">
        ${query ? `<h3>${escapeText(categoryLabel(key, kind))}</h3>` : ''}
        ${cards.map(item => noteCard(item, categories)).join('') || `<p class="group-empty">No ${kind}s here yet.</p>`}</section>`;
    }).join('');
  }
}
async function loadNotes() {
  const scope = assistantScope();
  const ticket = ++loadSequence;
  if (scope === 'guest') {
    loadPending = false;
    notesState.hidden = true;
    notes = readLocalArray(guestStorageKey);
    renderNotes();
    return;
  }
  loadPending = true;
  notesState.hidden = false;
  notesState.textContent = 'Loading entries…';
  if (!supabase) { loadPending = false; return; }
  const { data, error } = await supabase.from('notes').select('*').eq('user_id', scope).order('updated_at', { ascending: false });
  if (ticket !== loadSequence || assistantScope() !== scope) return;
  loadPending = false;
  if (error) {
    notes = [];
    notesState.textContent = 'Could not load your saved entries.';
    return;
  }
  notes = data || [];
  notesState.hidden = true;
  renderNotes();
}
async function updateEntry(id, changes) {
  const scope = assistantScope();
  if (scope === 'guest') {
    writeGuest(readLocalArray(guestStorageKey).map(item => item.id === id ? { ...item, ...changes } : item));
    return;
  }
  if (!supabase) throw new Error('You are not connected to the workspace.');
  const { error } = await supabase.from('notes').update(changes).eq('id', id).eq('user_id', scope);
  if (error) throw error;
}
async function changeTemplatePosition(item, destination, beforeId = null, after = false) {
  if (movingEntry || !item || item.kind !== 'template' || !templateCategories().includes(destination) || item.id === beforeId) return;
  movingEntry = true;
  const key = templateOrderKey();
  try {
    const target = sortedEntries(notes.filter(entry => entry.kind === 'template' && entry.id !== item.id && noteCategory(entry) === destination));
    const index = beforeId ? target.findIndex(x => x.id === beforeId) : -1;
    target.splice(index >= 0 ? index + Number(after) : target.length, 0, item);
    if (destination !== noteCategory(item)) await updateEntry(item.id, { category: destination, updated_at: new Date().toISOString() });
    const replaced = new Set(target.map(x => x.id));
    const untouched = sortedEntries(notes.filter(x => x.kind === 'template' && !replaced.has(x.id)));
    localStorage.setItem(key, JSON.stringify([...untouched, ...target].map(x => x.id)));
    activeCategories.template = destination;
    await loadNotes();
  } catch { notify('Could not move the template.'); await loadNotes(); }
  finally { movingEntry = false; }
}

function openEditor(item = null, kind = item ? itemKind(item) : 'note') {
  if (!noteForm.hidden && (autosaveDirty || autosaveInFlight)) {
    notify('Wait for the current entry to save first.');
    return;
  }
  editingId = item?.id || null;

  document.getElementById('noteEditorTitle').textContent =
    editingId ? 'Edit Entry' : 'New Entry';

  document.getElementById('noteKind').value = kind;
  updateEditorCategories(kind);
  document.getElementById('noteCategory').value = categoryLabel(item ? noteCategory(item) : activeCategories[kind], kind);
  document.getElementById('noteTitle').value = item?.title || '';
  document.getElementById('noteBody').value = item?.body || '';

  document.getElementById('deleteNoteButton').hidden = !editingId;

  setSaveStatus(editingId ? 'Saved' : 'Not saved');

  autosaveDirty = false;
  clearTimeout(autosaveTimer);
  editorGeneration++;

  noteForm.hidden = false;
  noteForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
  document.getElementById('noteTitle').focus();
}

function clearScopedNotes() {
  clearTimeout(autosaveTimer);
  autosaveDirty = false;
  editingId = null;
  editorGeneration++;
  noteForm.reset();
  noteForm.hidden = true;
  loadSequence++;
  loadPending = false;
  notesState.hidden = true;
  notes = [];
  notesList.textContent = '';
  activeCategories.template = categoryDefaults[0];
  activeCategories.note = fallbackCategory('note');
  clearDocuments();
}
function closeEditor() {
  clearTimeout(autosaveTimer);
  if (autosaveDirty || autosaveInFlight) {
    notify('Please wait for the entry to save before closing.');
    if (autosaveDirty && !autosaveInFlight) scheduleAutosave(0);
    return;
  }
  noteForm.reset();
  noteForm.hidden = true;
  editingId = null;
  editorGeneration++;
  setSaveStatus('Not saved');
}

function setSaveStatus(value) {
  const el = document.getElementById('noteSaveStatus');
  if (el) el.textContent = value;
}

function getEditorPayload() {
  return {
    kind: document.getElementById('noteKind').value,
    category: document.getElementById('noteCategory').value.trim() || 'Uncategorised',
    title: document.getElementById('noteTitle').value.trim(),
    body: document.getElementById('noteBody').value,
    updated_at: new Date().toISOString()
  };
}

async function persistEditor({ quiet = false } = {}) {
  if (noteForm.hidden) return false;

  const scope = assistantScope();
  const payload = getEditorPayload();
  payload.category = categoryKeys(payload.kind).find(key => categoryLabel(key, payload.kind).toLocaleLowerCase('en-GB') === payload.category.toLocaleLowerCase('en-GB')) || noteCategory(payload);

  if (!payload.title || !payload.body.trim()) {
    setSaveStatus('Add title and content to save');
    return false;
  }

  if (autosaveInFlight) {
    autosaveDirty = true;
    return false;
  }

  autosaveInFlight = true;
  autosaveDirty = false;

  const generation = editorGeneration;
  setSaveStatus('Saving…');

  try {
    if (scope === 'guest') {
      const entries = readLocalArray(guestStorageKey);
      if (editingId) {
        writeGuest(entries.map(item => item.id === editingId ? { ...item, ...payload } : item));
      } else {
        const id = crypto.randomUUID();
        writeGuest([...entries, { ...payload, id, pinned: false }]);
        editingId = id;
      }
    } else {
      if (!supabase) throw new Error('Workspace not connected');
      if (editingId) {
        await updateEntry(editingId, payload);
      } else {
        const result = await supabase.from('notes').insert({ ...payload, user_id: scope }).select('id').single();
        if (result.error) throw result.error;
        if (result.data?.id && generation === editorGeneration) editingId = result.data.id;
      }
    }
    if (generation === editorGeneration && editingId) {
      document.getElementById('deleteNoteButton').hidden = false;
      document.getElementById('noteEditorTitle').textContent = 'Edit Entry';
    }

    if (generation === editorGeneration) {
      activeCategories[payload.kind] = payload.category;
      setSaveStatus('Saved');
      if (!quiet) notify('Entry saved.');
      await loadNotes();
    }

    return true;
  } catch (error) {
    setSaveStatus('Save failed — retrying');
    if (!quiet) notify(error.message || 'Could not save the entry.');
    return false;
  } finally {
    autosaveInFlight = false;
    if (autosaveDirty && !noteForm.hidden) scheduleAutosave(250);
  }
}

function scheduleAutosave(delay = 900) {
  clearTimeout(autosaveTimer);
  autosaveDirty = true;
  setSaveStatus('Unsaved changes');
  autosaveTimer = setTimeout(() => persistEditor({ quiet: true }), delay);
}

// ======================================================
// SPAMEX 2.0 — BULK IMPORT AND OFFER MANAGEMENT
// ======================================================

function normaliseOffer(value) {
  return String(value || '')
    .toLocaleLowerCase('en-GB')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function parseStoredOffer(item) {
  try {
    const parsed = JSON.parse(item.raw_text);

    if (parsed && parsed.__spamex_v === 1) {
      return {
        rawText: parsed.rawText || '',
        analysis: parsed.analysis || {}
      };
    }
  } catch (_) {}

  return {
    rawText: item.raw_text || '',
    analysis: {}
  };
}

function getSelectedProfiles() {
  return [...document.querySelectorAll('#spamExScreen [data-route]:checked')]
    .map(input => ({
      id: input.dataset.route,
      name: ROUTE_PROFILES[input.dataset.route]
    }))
    .filter(profile => profile.name);
}

function updateProfileCount() {
  const count = getSelectedProfiles().length;
  const output = document.getElementById('spamExSelectedCount');

  if (output) {
    output.textContent = `${count} selected`;
  }
}

function updateBulkCount() {
  const input = document.getElementById('spamExBulkText');
  const output = document.getElementById('spamExBulkCount');

  if (input && output) {
    output.textContent = `${input.value.length.toLocaleString('en-GB')} characters`;
  }
}

function updateSpamExStats() {
  const total = spamExOffers.length;
  const matched = spamExOffers.filter(item => {
    const parsed = parseStoredOffer(item);
    return Boolean(parsed.analysis.matchedProfile);
  }).length;

  const reviewed = spamExOffers.filter(item => item.status === 'reviewed').length;

  document.getElementById('spamExTotal').textContent = total;
  document.getElementById('spamExMatched').textContent = matched;
  document.getElementById('spamExDuplicates').textContent = spamExDuplicates;
  document.getElementById('spamExReviewed').textContent = reviewed;
}

function renderSpamEX() {
  const query = document.getElementById('spamExSearch')
    .value.trim().toLocaleLowerCase('en-GB');

  const items = spamExOffers.filter(item => {
    const parsed = parseStoredOffer(item);
    const searchable = [
      item.source_label,
      parsed.rawText,
      parsed.analysis.route,
      parsed.analysis.cargo,
      parsed.analysis.pickup,
      parsed.analysis.delivery,
      parsed.analysis.contact
    ].join(' ').toLocaleLowerCase('en-GB');

    const statusMatch = spamExFilter === 'all' || item.status === spamExFilter;
    const textMatch = !query || searchable.includes(query);

    return statusMatch && textMatch;
  });

  spamExList.innerHTML = '';

  updateSpamExStats();

  if (!items.length) {
    spamExState.hidden = false;
    spamExState.textContent = spamExOffers.length
      ? 'No offers match this filter.'
      : 'No offers yet. Paste a batch of authorised freight offers above.';
    return;
  }

  spamExState.hidden = true;

  spamExList.innerHTML = items.map(item => {
    const { rawText, analysis } = parseStoredOffer(item);
    const matched = analysis.matchedProfile || '';
    const route = analysis.route || 'Route not identified';
    const cargo = analysis.cargo || 'Cargo not specified';
    const weight = analysis.weight || 'Weight not specified';
    const rate = [analysis.rate, analysis.currency].filter(Boolean).join(' ') || 'Rate not specified';
    const pickup = analysis.pickup || '';
    const delivery = analysis.delivery || '';
    const dates = [analysis.pickupDate, analysis.deliveryDate].filter(Boolean).join(' → ');
    const contact = analysis.contact || '';

    return `
      <article class="spamex-card" data-id="${escapeText(item.id)}">
        <div class="spamex-card-head">
          <div>
            <h3>${escapeText(matched || item.source_label || 'Freight offer')}</h3>
            <div class="spamex-meta">Added ${escapeText(formatDate(item.created_at))}</div>
          </div>
          <span class="spamex-status ${escapeText(item.status)}">
            ${item.status === 'new' ? 'New' : item.status === 'reviewed' ? 'Reviewed' : 'Blacklist'}
          </span>
        </div>

        <div class="spamex-analysis">
          <strong>${escapeText(route)}</strong>
          <p>${escapeText(cargo)} · ${escapeText(weight)}</p>
          <p>${escapeText(rate)}</p>
          ${pickup || delivery ? `<p>${escapeText(pickup)} ${pickup && delivery ? '→' : ''} ${escapeText(delivery)}</p>` : ''}
          ${dates ? `<p>${escapeText(dates)}</p>` : ''}
          ${contact ? `<p>${escapeText(contact)}</p>` : ''}
        </div>

        <details class="spamex-original">
          <summary>Original offer text</summary>
          <p class="spamex-body">${escapeText(rawText)}</p>
        </details>

        <div class="spamex-actions">
          ${item.status !== 'reviewed'
            ? '<button data-spam-action="reviewed" type="button">Mark reviewed</button>'
            : '<button data-spam-action="new" type="button">Move to new</button>'}
          ${item.status !== 'blacklist'
            ? '<button data-spam-action="blacklist" type="button">Add to blacklist</button>'
            : '<button data-spam-action="new" type="button">Remove from blacklist</button>'}
          <button data-spam-action="copy" type="button">Copy offer</button>
          <button data-spam-action="delete" type="button">Delete</button>
        </div>
      </article>
    `;
  }).join('');
}

async function loadSpamEX() {
  if (!supabase || !currentSession?.user) return;

  spamExState.hidden = false;
  spamExState.textContent = 'Loading offers…';
  spamExList.innerHTML = '';

  const { data, error } = await supabase
    .from('spamex_offers')
    .select('*')
    .eq('user_id', currentSession.user.id)
    .order('created_at', { ascending: false });

  if (error) {
    spamExState.textContent = error.message.includes('spamex_offers')
      ? 'SpamEX database table is not installed yet. Check the existing database migration.'
      : `Could not load offers: ${error.message}`;
    return;
  }

  spamExOffers = data || [];
  renderSpamEX();
}

function showSpamEX() {
  workspaceContent.hidden = true;
  logisticsScreen.hidden = true;
  spamExScreen.hidden = false;
  window.scrollTo(0, 0);
  updateProfileCount();
  updateBulkCount();
  loadSpamEX();
}

async function analyzeSpamEX() {
  if (spamExBusy) return;

  if (!supabase || !currentSession?.user) {
    notify('Sign in to use SpamEX.');
    return;
  }

  const input = document.getElementById('spamExBulkText');
  const button = document.getElementById('spamExAnalyze');
  const state = document.getElementById('spamExAnalysisState');
  const rawInput = input.value.trim();

  if (rawInput.length < 20) {
    notify('Paste freight offer text before starting analysis.');
    input.focus();
    return;
  }

  if (rawInput.length > 50000) {
    notify('The import is too large. Split it into smaller batches.');
    return;
  }

  const profiles = getSelectedProfiles();

  if (!profiles.length) {
    notify('Select at least one route profile.');
    return;
  }

  spamExBusy = true;
  button.disabled = true;
  button.textContent = 'Analysing…';
  state.hidden = false;
  state.textContent = 'AI is identifying individual freight offers and matching routes…';

  try {
    const { data: { session }, error: sessionError } =
      await supabase.auth.getSession();

    if (sessionError) throw sessionError;

    if (!session?.access_token) {
      throw new Error('Your session has expired. Please sign in again.');
    }

    currentSession = session;

    const response = await fetch('/api/spamex-analyze', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Authorization': `Bearer ${session.access_token}`
      },
      body: JSON.stringify({
        text: rawInput,
        profiles
      })
    });

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || `Analysis failed (${response.status}).`);
    }

    if (!Array.isArray(result.offers) || !result.offers.length) {
      throw new Error('AI did not identify any separate freight offers. Try pasting the text again.');
    }

    const cleanedOffers = result.offers
      .map(offer => ({
        ...offer,
        rawText: String(offer.rawText || '').trim()
      }))
      .filter(offer => offer.rawText.length >= 10);

    if (!cleanedOffers.length) {
      throw new Error('No valid offers were returned by the analysis.');
    }

    const normalized = cleanedOffers.map(offer => ({
      offer,
      normalizedText: normaliseOffer(offer.rawText)
    })).filter(item => item.normalizedText.length >= 12);

    const uniqueInBatch = [];
    const seenInBatch = new Set();

    for (const item of normalized) {
      if (seenInBatch.has(item.normalizedText)) {
        spamExDuplicates++;
        continue;
      }

      seenInBatch.add(item.normalizedText);
      uniqueInBatch.push(item);
    }

    const normalizedValues = uniqueInBatch.map(item => item.normalizedText);

    let existingValues = [];

    if (normalizedValues.length) {
      const { data: existing, error: existingError } = await supabase
        .from('spamex_offers')
        .select('normalized_text')
        .eq('user_id', currentSession.user.id)
        .in('normalized_text', normalizedValues);

      if (existingError) throw existingError;

      existingValues = (existing || []).map(item => item.normalized_text);
    }

    const existingSet = new Set(existingValues);
    const rows = [];

    for (const item of uniqueInBatch) {
      if (existingSet.has(item.normalizedText)) {
        spamExDuplicates++;
        continue;
      }

      const matchedProfile = item.offer.matchedProfile || null;

      rows.push({
        user_id: currentSession.user.id,
        source_label: matchedProfile || 'B2P Bulk Import',
        raw_text: JSON.stringify({
          __spamex_v: 1,
          rawText: item.offer.rawText,
          analysis: item.offer
        }),
        normalized_text: item.normalizedText,
        status: 'new'
      });
    }

    if (rows.length) {
      const { error: insertError } = await supabase
        .from('spamex_offers')
        .insert(rows);

      if (insertError) {
        if (insertError.code === '23505') {
          throw new Error('Some offers were already imported in another session. Reload the offers and try again.');
        }
        throw insertError;
      }
    }

    await loadSpamEX();

    input.value = '';
    updateBulkCount();

    state.hidden = false;
    state.textContent =
      `Analysis complete. ${rows.length} new offers saved. ${spamExDuplicates} duplicates skipped.`;

    notify(`${rows.length} new offers saved.`);
  } catch (error) {
    console.error('SpamEX analysis error:', error);
    state.hidden = false;
    state.textContent = error.message || 'Could not analyse these offers.';
    notify(error.message || 'SpamEX analysis failed.');
  } finally {
    spamExBusy = false;
    button.disabled = false;
    button.textContent = '✦ Analyze offers';
  }
}

// ======================================================
// AUTHENTICATION AND NAVIGATION
// ======================================================

document.getElementById('openAuth').addEventListener('click', () => {
  if (currentSession?.user) {
    showPrivateView();
    renderAuthenticatedState();
  } else {
    openLogin();
  }
});

workspaceSignIn.addEventListener('click', openLogin);
document.getElementById('closeAuth').addEventListener('click', closeLogin);
document.getElementById('openLogistics').addEventListener('click', showLogistics);
document.getElementById('openRateAnalysis').addEventListener('click', showRateAnalysis);
document.getElementById('backFromRateAnalysis').addEventListener('click', showWorkspace);
document.getElementById('rateSignIn').addEventListener('click', () => {returnToRatesAfterLogin=true;openLogin();});
document.getElementById('backFromSpamEX').addEventListener('click', showWorkspace);
document.getElementById('backToWorkspace').addEventListener('click', showWorkspace);

overlay.addEventListener('click', event => {
  if (event.target === overlay) closeLogin();
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeLogin();
});

workspaceNav.addEventListener('click', showPrivateView);

translatorNav.addEventListener('click', showPublicView);

workspaceSubnav.addEventListener('click', event => {
  const button = event.target.closest('[data-workspace-section]');
  if (!button) return;

  const section = button.dataset.workspaceSection;

  if (section === 'assistant') {
    showPrivateView();
    showLogistics();
  } else if (section === 'rates') {
    showRateAnalysis();
  }
});

loginForm.addEventListener('submit', async event => {
  event.preventDefault();

  const email = document.getElementById('loginEmail').value.trim();
  const password = document.getElementById('loginPassword').value;

  if (!supabase) {
    showMessage('Authentication is not configured yet. Check the Supabase settings in Cloudflare.', true);
    return;
  }

  const submit = loginForm.querySelector('button[type="submit"]');
  submit.disabled = true;
  submit.textContent = 'Checking access…';
  showMessage('Checking your details…');

  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password
    });

    if (error) throw error;

    currentSession = data.session;
    const reopenRates = returnToRatesAfterLogin;
    returnToRatesAfterLogin=false;
    closeLogin();
    showPrivateView();
    if (reopenRates) showRateAnalysis();
    renderAuthenticatedState();
  } catch (error) {
    showMessage(error.message || 'Sign-in failed. Check your email and password.', true);
  } finally {
    submit.disabled = false;
    submit.innerHTML = 'Sign in <span>→</span>';
  }
});

logoutButton.addEventListener('click', async () => {
  if (supabase) await supabase.auth.signOut();
  currentSession = null;
  clearScopedNotes();
  renderAuthenticatedState();
  showPublicView();
});

// ======================================================
// SPAMEX EVENTS
// ======================================================

document.getElementById('spamExAnalyze')
  .addEventListener('click', analyzeSpamEX);

document.getElementById('spamExBulkText')
  .addEventListener('input', updateBulkCount);

document.querySelectorAll('#spamExScreen [data-route]')
  .forEach(input => input.addEventListener('change', updateProfileCount));

document.getElementById('spamExSearch')
  .addEventListener('input', renderSpamEX);

document.querySelectorAll('#spamExScreen [data-spam-filter]')
  .forEach(button => button.addEventListener('click', () => {
    spamExFilter = button.dataset.spamFilter;

    document.querySelectorAll('#spamExScreen [data-spam-filter]')
      .forEach(tab => tab.classList.toggle('active', tab === button));

    renderSpamEX();
  }));

spamExList.addEventListener('click', async event => {
  const button = event.target.closest('button[data-spam-action]');
  if (!button) return;

  if (!supabase || !currentSession?.user) {
    notify('Sign in to use SpamEX.');
    return;
  }

  const card = button.closest('.spamex-card');
  const item = spamExOffers.find(entry => entry.id === card?.dataset.id);

  if (!item) return;

  const action = button.dataset.spamAction;

  if (action === 'copy') {
    const { rawText } = parseStoredOffer(item);

    try {
      await navigator.clipboard.writeText(rawText);
      notify('Offer copied.');
    } catch {
      notify('Could not copy the offer.');
    }
    return;
  }

  if (action === 'delete') {
    if (!confirm('Delete this offer permanently?')) return;

    const { error } = await supabase
      .from('spamex_offers')
      .delete()
      .eq('id', item.id)
      .eq('user_id', currentSession.user.id);

    if (error) {
      notify(error.message);
      return;
    }

    notify('Offer deleted.');
  } else {
    const { error } = await supabase
      .from('spamex_offers')
      .update({
        status: action,
        updated_at: new Date().toISOString()
      })
      .eq('id', item.id)
      .eq('user_id', currentSession.user.id);

    if (error) {
      notify(error.message);
      return;
    }

    notify(
      action === 'blacklist'
        ? 'Offer added to blacklist.'
        : action === 'reviewed'
          ? 'Offer marked as reviewed.'
          : 'Offer moved to new.'
    );
  }

  await loadSpamEX();
});

// ======================================================
// NOTES EVENTS
// ======================================================

function setAssistantView(view, {force=false} = {}) {
  if (!force && assistantView === view) return;
  if (!force && !noteForm.hidden) {
    closeEditor();
    if (!noteForm.hidden) return;
  }
  assistantView = view;
  const documents = view === 'documents';
  document.getElementById('assistantEntries').hidden = documents;
  document.getElementById('assistantDocuments').hidden = !documents;
  logisticsScreen.querySelectorAll('[data-assistant-view]').forEach(button => {
    const active = button.dataset.assistantView === view;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  if (documents) showDocuments(assistantScope());
  else loadNotes();
}

logisticsScreen.querySelectorAll('[data-assistant-view]').forEach(button =>
  button.addEventListener('click', () => setAssistantView(button.dataset.assistantView)));
document.getElementById('cancelNote').addEventListener('click', closeEditor);
document.getElementById('cancelNoteBottom').addEventListener('click', closeEditor);
notesList.addEventListener('input', event => { if (event.target.matches('.notes-search')) renderNotes(); });
notesList.addEventListener('submit', event => {
  if (!event.target.matches('.category-edit')) return;
  event.preventDefault();
  saveCategory(event);
});
notesList.addEventListener('click', event => {
  const button = event.target.closest('button');
  const kind = button && currentPanel(button);
  if (!kind || loadPending) return;
  if (button.matches('.template-category-tabs [data-category]')) {
    if (activeCategories[kind] === button.dataset.category) return;
    activeCategories[kind] = button.dataset.category;
    pane(kind).querySelector('.notes-search').value = '';
    pane(kind).querySelector('.category-edit').hidden = true;
    renderNotes();
    [...pane(kind).querySelectorAll('.template-category-tabs button')].find(item => item.dataset.category === activeCategories[kind])?.focus();
    return;
  }
  switch (button.dataset.columnAction) {
    case 'new': openEditor(null, kind); break;
    case 'category-add': showCategoryEditor(kind); break;
    case 'category-rename': showCategoryEditor(kind, activeCategories[kind]); break;
    case 'category-delete': removeCategory(kind); break;
    case 'category-cancel': pane(kind).querySelector('.category-edit').hidden = true; break;
  }
});

notesList.addEventListener('change', async event => {
  if (!event.target.matches('.note-move') || !event.target.value || movingEntry || loadPending) return;
  const item = notes.find(entry => entry.id === event.target.closest('.note-card')?.dataset.id);
  const target = event.target.value;
  if (!item || !categoryKeys(itemKind(item)).includes(target)) return;
  if (itemKind(item) === 'template') return changeTemplatePosition(item, target);
  movingEntry = true;
  const scope = assistantScope();
  try {
    await updateEntry(item.id, {category:target, updated_at:new Date().toISOString()});
    if (scope !== assistantScope()) return;
    activeCategories.note = target;
    await loadNotes();
  } catch { notify('Could not move the note.'); }
  finally { movingEntry = false; }
});
function clearDropHighlight() {
  logisticsScreen.querySelectorAll('.is-drop-target').forEach(el => el.classList.remove('is-drop-target'));
}
notesList.addEventListener('dragstart', event => {
  const card = event.target.closest('.note-card[draggable=true]');
  if (!card || movingEntry) return;
  draggingTemplate = card.dataset.id;
  event.dataTransfer.setData('application/x-lingo-template', draggingTemplate);
  event.dataTransfer.effectAllowed = 'move';
});
logisticsScreen.addEventListener('dragover', event => {
  const target = event.target.closest('.note-card[draggable=true]') || event.target.closest('[data-category]');
  if (!draggingTemplate || !target || currentPanel(target) !== 'template') return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  clearDropHighlight();
  target.classList.add('is-drop-target');
});
logisticsScreen.addEventListener('drop', event => {
  const group = event.target.closest('[data-category]');
  if (!draggingTemplate || !group || currentPanel(group) !== 'template') return;
  event.preventDefault();
  const item = notes.find(entry => entry.id === draggingTemplate);
  const card = event.target.closest('.note-card[draggable=true]');
  const target = card ? notes.find(entry => entry.id === card.dataset.id) : null;
  draggingTemplate = null;
  clearDropHighlight();
  if (!item || target?.id === item.id) return;
  if (target && Boolean(target.pinned) !== Boolean(item.pinned) && noteCategory(item) === group.dataset.category) {
    notify('Pin or unpin to move between pinned and ordinary entries.');
    return;
  }
  const rect = card?.getBoundingClientRect();
  changeTemplatePosition(item, group.dataset.category, target?.id, Boolean(rect && event.clientY > rect.top + rect.height/2));
});
notesList.addEventListener('dragend', () => { draggingTemplate = null; clearDropHighlight(); });

notesList.addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]');
  if (!button || loadPending || movingEntry) return;

  const card = button.closest('.note-card');
  const item = notes.find(entry => entry.id === card?.dataset.id);

  if (!item) return;

  if (button.dataset.action === 'edit') {
    openEditor(item);
  }
  if (button.dataset.action === 'delete') {
    if (!noteForm.hidden) return notify('Close the entry editor before deleting an entry.');
    await deleteEntry(item.id, item.title);
  }

  if (button.dataset.action === 'pin') {
    button.disabled = true;
    try {
      await updateEntry(item.id, { pinned: !item.pinned, updated_at: new Date().toISOString() });
      await loadNotes();
      notify(item.pinned ? 'Entry unpinned.' : 'Entry pinned to the top.');
    } catch { notify('Could not change pin status.'); }
    finally { button.disabled = false; }
  }

  if (button.dataset.action === 'up' || button.dataset.action === 'down') {
    const peers = sortedEntries(notes.filter(x => x.kind === 'template' && noteCategory(x) === noteCategory(item) && Boolean(x.pinned) === Boolean(item.pinned)));
    const down = button.dataset.action === 'down';
    const target = peers[peers.findIndex(x => x.id === item.id) + (down ? 1 : -1)];
    if (target) await changeTemplatePosition(item, noteCategory(item), target.id, down);
  }

  if (button.dataset.action === 'copy') {
    try {
      await navigator.clipboard.writeText(item.body);
      notify('Text copied.');
    } catch {
      notify('Could not copy the text.');
    }
  }
});

document.getElementById('noteKind').addEventListener('change', event => {
  const kind = event.target.value;
  updateEditorCategories(kind);
  document.getElementById('noteCategory').value = categoryLabel(activeCategories[kind], kind);
  scheduleAutosave();
});
noteForm.addEventListener('input', event => {
  if (event.target.matches('#noteTitle, #noteBody, #noteCategory, #noteKind')) {
    scheduleAutosave();
  }
});

noteForm.addEventListener('submit', async event => {
  event.preventDefault();
  clearTimeout(autosaveTimer);

  const saveButton = document.getElementById('saveNoteButton');
  saveButton.disabled = true;
  saveButton.textContent = 'Saving…';

  const saved = await persistEditor();

  if (saved) {
    noteForm.hidden = true;
    noteForm.reset();
    editingId = null;
    editorGeneration++;
  }

  saveButton.disabled = false;
  saveButton.textContent = 'Save';
});

async function deleteEntry(id, title) {
  if (!id || autosaveInFlight || movingEntry || loadPending) return;
  if (!confirm(`Delete “${title}” permanently? This cannot be undone.`)) return;
  movingEntry = true;
  const scope = assistantScope();
  try {
    if (scope === 'guest') writeGuest(readLocalArray(guestStorageKey).filter(item => item.id !== id));
    else {
      const { error } = await supabase.from('notes').delete().eq('id', id).eq('user_id', scope);
      if (error) throw error;
    }
    if (assistantScope() !== scope) return;
    if (editingId === id) { autosaveDirty = false; closeEditor(); }
    await loadNotes();
    notify('Entry deleted.');
  } catch { notify('Could not delete the entry.'); }
  finally { movingEntry = false; }
}
document.getElementById('deleteNoteButton').addEventListener('click', () =>
  deleteEntry(editingId, document.getElementById('noteTitle').value));

// ======================================================
// INITIAL STATE
// ======================================================

if (!supabase) {
  renderAuthenticatedState();
  showMessage('Check the Supabase settings in Cloudflare.');
} else if (currentSession?.user) {
  renderAuthenticatedState();
} else {
  updatePublicSignInButton();
}

updateProfileCount();
updateBulkCount();
