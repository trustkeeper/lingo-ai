
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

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
let activeKind = 'note';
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
  overlay.hidden = true;
}

function showPrivateView() {
  publicShell.hidden = false;
  publicMain.hidden = true;
  privateView.hidden = false;
  publicShell.classList.add('workspace-mode');
  workspaceContent.hidden = false;
  logisticsScreen.hidden = true;
  spamExScreen.hidden = true;
  workspaceNav.classList.add('active');
  workspaceNav.setAttribute('aria-expanded', 'true');
  workspaceSubnav.hidden = false;
  translatorNav.classList.remove('active');
  renderAuthenticatedState();
  window.scrollTo(0, 0);
}

function showPublicView() {
  privateView.hidden = true;
  publicMain.hidden = false;
  publicShell.classList.remove('workspace-mode');
  workspaceNav.classList.remove('active');
  workspaceNav.setAttribute('aria-expanded', 'false');
  workspaceSubnav.hidden = true;
  translatorNav.classList.add('active');
  window.scrollTo(0, 0);
}

function showLogistics() {
  workspaceContent.hidden = true;
  spamExScreen.hidden = true;
  logisticsScreen.hidden = false;
  renderAuthenticatedState();
  window.scrollTo(0, 0);
  loadNotes();
}

function showWorkspace() {
  logisticsScreen.hidden = true;
  spamExScreen.hidden = true;
  workspaceContent.hidden = false;
  closeEditor();
  window.scrollTo(0, 0);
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
        if (!privateView.hidden && !logisticsScreen.hidden) loadNotes();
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
function templateCategories() {
  return [...new Set([...categoryDefaults, ...categoryConfig().map(item => item.key), ...notes.filter(item => item.kind === 'template').map(noteCategory)])];
}
const templateCategoryBar = document.getElementById('templateCategories');
const templateCategoryTabs = document.getElementById('templateCategoryTabs');
const templateCategoryForm = document.getElementById('templateCategoryForm');
const templateCategoryName = document.getElementById('templateCategoryName');
let activeCategory = categoryDefaults[0];
let categoryBeingRenamed = null;

function categoryConfigKey() { return 'lingo-template-categories-v1:' + assistantScope(); }
function categoryConfig() {
  return readLocalArray(categoryConfigKey()).filter(item => item && typeof item.key === 'string' && typeof item.label === 'string');
}
function categoryLabel(key) { return categoryConfig().find(item => item.key === key)?.label || key; }
function updateCategoryBar(categories) {
  templateCategoryBar.hidden = activeKind !== 'template';
  if (activeKind !== 'template') return;
  if (!categories.includes(activeCategory)) activeCategory = categories[0];
  templateCategoryTabs.innerHTML = categories.map(key =>
    `<button class="note-tab${key === activeCategory ? ' active' : ''}" type="button" aria-pressed="${key === activeCategory}" data-category="${escapeText(key)}">${escapeText(categoryLabel(key))}</button>`
  ).join('');
  document.getElementById('assistantCategories').innerHTML = categories
    .map(key => `<option value="${escapeText(categoryLabel(key))}"></option>`).join('');
}
templateCategoryTabs.addEventListener('click', event => {
  const button = event.target.closest('button[data-category]');
  if (!button || activeCategory === button.dataset.category) return;
  activeCategory = button.dataset.category;
  templateCategoryForm.hidden = true;
  renderNotes();
  [...templateCategoryTabs.children].find(tab => tab.dataset.category === activeCategory)?.focus();
});
function showCategoryEditor(key = null) {
  categoryBeingRenamed = key;
  templateCategoryName.value = key ? categoryLabel(key) : '';
  templateCategoryForm.hidden = false;
  templateCategoryName.focus();
}
document.getElementById('addTemplateCategory').addEventListener('click', () => showCategoryEditor());
document.getElementById('renameTemplateCategory').addEventListener('click', () => showCategoryEditor(activeCategory));
document.getElementById('cancelTemplateCategory').addEventListener('click', () => { templateCategoryForm.hidden = true; });
templateCategoryForm.addEventListener('submit', event => {
  event.preventDefault();
  const label = templateCategoryName.value.trim();
  if (!label) return;
  const keys = templateCategories();
  const normalized = label.toLocaleLowerCase('en-GB');
  if (keys.some(key => key !== categoryBeingRenamed &&
    (categoryLabel(key).toLocaleLowerCase('en-GB') === normalized || key.toLocaleLowerCase('en-GB') === normalized))) {
    return notify('A category with this name already exists.');
  }
  const key = categoryBeingRenamed || noteCategory({kind:'template', category:label});
  if (!categoryBeingRenamed && keys.includes(key)) return notify('This name is already used by another category.');
  try {
    localStorage.setItem(categoryConfigKey(), JSON.stringify([...categoryConfig().filter(item => item.key !== key), { key, label }]));
    activeCategory = key;
    templateCategoryForm.hidden = true;
    renderNotes();
  } catch { notify('Could not save this category in the browser.'); }
});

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
  const template = item.kind === 'template';
  const category = noteCategory(item);
  const title = escapeText(item.title);
  return `
    <article class="note-card" data-id="${escapeText(item.id)}"${template ? ' draggable="true"' : ''}>
      <div class="note-card-top">
        <div>
          <h3>${title}</h3>
          <div class="note-meta">
            ${!template && category !== 'Uncategorised' ? `<span class="note-chip">${escapeText(category)}</span>` : ''}
            <span class="note-date">${escapeText(formatDate(item.updated_at))}</span>
          </div>
        </div>
        <div class="note-card-actions">
          <button class="small-action" data-action="pin" type="button" aria-pressed="${Boolean(item.pinned)}" title="${item.pinned ? 'Remove this entry from the top of the list' : 'Keep this entry at the top of this list'}">${item.pinned ? '★ Unpin' : '☆ Pin'}</button>
          <button class="small-action" data-action="copy" type="button">Copy</button>
          <button class="small-action" data-action="edit" type="button">Edit</button>
          ${template ? `<button class="small-action" data-action="up" type="button" aria-label="Move ${title} up">↑</button>
          <button class="small-action" data-action="down" type="button" aria-label="Move ${title} down">↓</button>
          <select class="note-move" aria-label="Move ${title} to category"><option value="">Move to…</option>${categories.filter(x => x !== category).map(name => `<option value="${escapeText(name)}">${escapeText(categoryLabel(name))}</option>`).join('')}</select>` : ''}
        </div>
      </div>
      <p class="note-body">${escapeText(item.body)}</p>
    </article>
  `;
}
function renderNotes() {
  const query = document.getElementById('notesSearch').value.trim().toLocaleLowerCase('en-GB');
  const matched = sortedEntries(notes.filter(item => (item.kind === 'template' ? 'template' : 'note') === activeKind && (!query ||
    `${item.title} ${item.body} ${categoryLabel(noteCategory(item))}`.toLocaleLowerCase('en-GB').includes(query))));
  const categories = templateCategories();
  updateCategoryBar(categories);
  if (activeKind === 'template') {
    const entries = query ? matched : matched.filter(item => noteCategory(item) === activeCategory);
    notesState.hidden = !query || entries.length > 0;
    notesState.textContent = 'No templates match your search.';
    const displayed = query ? categories.filter(key => entries.some(item => noteCategory(item) === key)) : [activeCategory];
    notesList.innerHTML = displayed.map(key => {
      const cards = entries.filter(item => noteCategory(item) === key);
      return `<section class="note-group" data-category="${escapeText(key)}">
        ${query ? `<h3>${escapeText(categoryLabel(key))}</h3>` : ''}
        ${cards.map(item => noteCard(item, categories)).join('') || '<p class="group-empty">No templates yet. Use “New template” or drag one onto this category.</p>'}</section>`;
    }).join('');
  } else {
    notesState.hidden = matched.length > 0;
    notesState.textContent = query ? 'No notes match your search.' : 'No notes yet. Use “New note” to add one.';
    notesList.innerHTML = matched.map(item => noteCard(item)).join('');
  }
}
async function loadNotes() {
  const scope = assistantScope();
  const ticket = ++loadSequence;
  if (scope === 'guest') {
    notes = readLocalArray(guestStorageKey);
    renderNotes();
    return;
  }
  notesState.hidden = false;
  notesState.textContent = 'Loading entries…';
  notesList.innerHTML = '';
  if (!supabase) return;
  const { data, error } = await supabase.from('notes').select('*').eq('user_id', scope).order('updated_at', { ascending: false });
  if (ticket !== loadSequence || assistantScope() !== scope) return;
  if (error) {
    notes = [];
    notesState.textContent = 'Could not load your saved entries.';
    return;
  }
  notes = data || [];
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
    activeCategory = destination;
    await loadNotes();
  } catch { notify('Could not move the template.'); await loadNotes(); }
  finally { movingEntry = false; }
}

function openEditor(item = null) {
  if (!noteForm.hidden && (autosaveDirty || autosaveInFlight)) {
    notify('Wait for the current entry to save first.');
    return;
  }
  editingId = item?.id || null;

  document.getElementById('noteEditorTitle').textContent =
    editingId ? 'Edit Entry' : 'New Entry';

  document.getElementById('noteKind').value =
    item?.kind || (activeKind === 'template' ? 'template' : 'note');

  document.getElementById('noteCategory').value = item ? (item.kind === 'template' ? categoryLabel(noteCategory(item)) : noteCategory(item)) : activeKind === 'template' ? categoryLabel(activeCategory) : '';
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
  notes = [];
  notesList.textContent = '';
  activeCategory = categoryDefaults[0];
  templateCategoryForm.hidden = true;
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
  payload.category = payload.kind === 'template'
    ? (templateCategories().find(key => categoryLabel(key).toLocaleLowerCase('en-GB') === payload.category.toLocaleLowerCase('en-GB')) || noteCategory(payload))
    : noteCategory(payload);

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
    showPrivateView();
    showWorkspace();
    notify('Rate Analysis is coming soon.');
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
    closeLogin();
    showPrivateView();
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

document.getElementById('newNoteButton')
  .addEventListener('click', () => openEditor());

document.getElementById('cancelNote')
  .addEventListener('click', closeEditor);

document.getElementById('cancelNoteBottom')
  .addEventListener('click', closeEditor);

document.getElementById('notesSearch')
  .addEventListener('input', renderNotes);

document.querySelectorAll('#logisticsScreen [data-kind]').forEach(button => button.addEventListener('click', () => {
  if (activeKind === button.dataset.kind) return;
  if (!noteForm.hidden) {
    closeEditor();
    if (!noteForm.hidden) return;
  }
  activeKind = button.dataset.kind;
  templateCategoryForm.hidden = true;
  document.querySelectorAll('#logisticsScreen [data-kind]').forEach(tab => {
    tab.classList.toggle('active', tab === button);
    tab.setAttribute('aria-pressed', String(tab === button));
  });
  document.getElementById('newNoteButton').textContent = activeKind === 'template' ? '＋ New template' : '＋ New note';
  document.getElementById('notesSearch').value = '';
  renderNotes();
}));

notesList.addEventListener('change', event => {
  if (!event.target.matches('.note-move') || !event.target.value) return;
  const item = notes.find(entry => entry.id === event.target.closest('.note-card')?.dataset.id);
  changeTemplatePosition(item, event.target.value);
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
  if (!draggingTemplate || !target) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  clearDropHighlight();
  target.classList.add('is-drop-target');
});
logisticsScreen.addEventListener('drop', event => {
  const group = event.target.closest('[data-category]');
  if (!draggingTemplate || !group) return;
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
  if (!button) return;

  const card = button.closest('.note-card');
  const item = notes.find(entry => entry.id === card?.dataset.id);

  if (!item) return;

  if (button.dataset.action === 'edit') {
    openEditor(item);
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

document.getElementById('deleteNoteButton').addEventListener('click', async () => {
  if (!editingId || autosaveInFlight) return;
  if (!confirm('Delete this entry permanently? This cannot be undone.')) return;
  const id = editingId;
  const scope = assistantScope();
  try {
    if (scope === 'guest') writeGuest(readLocalArray(guestStorageKey).filter(item => item.id !== id));
    else {
      const { error } = await supabase.from('notes').delete().eq('id', id).eq('user_id', scope);
      if (error) throw error;
    }
    autosaveDirty = false;
    closeEditor();
    await loadNotes();
    notify('Entry deleted.');
  } catch { notify('Could not delete the entry.'); }
});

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
