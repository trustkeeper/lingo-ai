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
const publicSignInButton = document.getElementById('openAuth');
const workspaceContent = document.getElementById('privateContent');
const logisticsScreen = document.getElementById('logisticsScreen');
const spamExScreen = document.getElementById('spamExScreen');
const spamExList = document.getElementById('spamExList');
const spamExState = document.getElementById('spamExState');
let spamExOffers = [];
let spamExFilter = 'all';
const noteForm = document.getElementById('noteForm');
const notesList = document.getElementById('notesList');
const notesState = document.getElementById('notesState');
const toast = document.getElementById('toast');
let supabase = null;
let currentSession = null;
let notes = [];
let activeKind = 'all';
let editingId = null;
let autosaveTimer = null;
let autosaveInFlight = false;
let autosaveDirty = false;
let editorGeneration = 0;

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
function openLogin() { overlay.hidden = false; document.getElementById('loginEmail').focus(); }
function closeLogin() { overlay.hidden = true; }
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

try {
  const configResponse = await fetch('/api/auth-config', { headers: { Accept: 'application/json' } });
  const config = await configResponse.json();
  if (configResponse.ok && config.supabaseUrl && config.supabaseAnonKey) {
    supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    const { data: { session } } = await supabase.auth.getSession();
    currentSession = session;
    supabase.auth.onAuthStateChange((_event, sessionNow) => {
      currentSession = sessionNow;
      updatePublicSignInButton();
      if (sessionNow && !privateView.hidden && !logisticsScreen.hidden) loadNotes();
    });
  }
} catch (error) {
  console.error('Auth configuration unavailable:', error);
}

function updatePublicSignInButton() {
  if (publicSignInButton) publicSignInButton.hidden = Boolean(currentSession?.user);
}

function renderAuthenticatedState() {
  updatePublicSignInButton();
  if (currentSession?.user) {
    authState.textContent = `Signed in as ${currentSession.user.email}. Workspace connected.`;
    authState.classList.add('authenticated');
    logoutButton.hidden = false;
  } else {
    authState.textContent = 'Sign in to access your private workspace.';
    authState.classList.remove('authenticated');
    logoutButton.hidden = true;
  }
}

function escapeText(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}
function formatDate(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}
function filteredNotes() {
  const query = document.getElementById('notesSearch').value.trim().toLocaleLowerCase('en-GB');
  return notes.filter(item => {
    const kindMatch = activeKind === 'all' || item.kind === activeKind;
    const textMatch = !query || `${item.title} ${item.body} ${item.category}`.toLocaleLowerCase('en-GB').includes(query);
    return kindMatch && textMatch;
  }).sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || new Date(b.updated_at) - new Date(a.updated_at));
}
function renderNotes() {
  const items = filteredNotes();
  notesList.innerHTML = '';
  if (!items.length) {
    notesState.hidden = false;
    notesState.textContent = notes.length ? 'No entries match your search.' : 'There are no entries yet. Select “New Entry” to add your first note or template.';
    return;
  }
  notesState.hidden = true;
  notesList.innerHTML = items.map(item => `
    <article class="note-card" data-id="${escapeText(item.id)}">
      <div class="note-card-top"><div>
        <h3>${escapeText(item.title)}</h3>
        <div class="note-meta"><span class="note-chip">${item.kind === 'template' ? 'Message Template' : 'Note'}</span><span class="note-chip">${escapeText(item.category || 'Uncategorised')}</span><span class="note-date">${escapeText(formatDate(item.updated_at))}</span></div>
      </div><div class="note-card-actions"><button class="small-action" data-action="pin" type="button">${item.pinned ? '★ Pinned' : '☆ Pin'}</button><button class="small-action" data-action="copy" type="button">Copy</button><button class="small-action" data-action="edit" type="button">Edit</button></div></div>
      <p class="note-body">${escapeText(item.body)}</p>
    </article>`).join('');
}
async function loadNotes() {
  if (!supabase || !currentSession?.user) return;
  notesState.hidden = false;
  notesState.textContent = 'Loading entries…';
  notesList.innerHTML = '';
  const { data, error } = await supabase.from('notes').select('*').eq('user_id', currentSession.user.id).order('updated_at', { ascending: false });
  if (error) {
    notesState.textContent = error.message.includes('kind') ? 'The database needs a migration to support entry types. We will provide the required steps separately.' : `Could not load entries: ${error.message}`;
    return;
  }
  notes = data || [];
  renderNotes();
}
function openEditor(item = null) {
  editingId = item?.id || null;
  document.getElementById('noteEditorTitle').textContent = editingId ? 'Edit Entry' : 'New Entry';
  document.getElementById('noteKind').value = item?.kind || (activeKind === 'template' ? 'template' : 'note');
  document.getElementById('noteCategory').value = item?.category || '';
  document.getElementById('noteTitle').value = item?.title || '';
  document.getElementById('noteBody').value = item?.body || '';
  document.getElementById('deleteNoteButton').hidden = !editingId;
  setSaveStatus(editingId ? 'Saved' : 'Not saved');
  autosaveDirty = false; clearTimeout(autosaveTimer); editorGeneration++;
  noteForm.hidden = false;
  noteForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
  document.getElementById('noteTitle').focus();
}
function closeEditor() { clearTimeout(autosaveTimer); if (autosaveDirty) { notify('Please wait for the entry to save before closing.'); scheduleAutosave(0); return; } noteForm.reset(); noteForm.hidden = true; editingId = null; editorGeneration++; setSaveStatus('Not saved'); }
function setSaveStatus(value) { const el = document.getElementById('noteSaveStatus'); if (el) el.textContent = value; }
function getEditorPayload() { return { user_id: currentSession.user.id, kind: document.getElementById('noteKind').value, category: document.getElementById('noteCategory').value.trim() || 'Uncategorised', title: document.getElementById('noteTitle').value.trim(), body: document.getElementById('noteBody').value, updated_at: new Date().toISOString() }; }
async function persistEditor({quiet = false} = {}) {
  if (!supabase || !currentSession?.user || noteForm.hidden) return false;
  const payload = getEditorPayload();
  if (!payload.title || !payload.body.trim()) { setSaveStatus('Add title and content to save'); return false; }
  if (autosaveInFlight) { autosaveDirty = true; return false; }
  autosaveInFlight = true; autosaveDirty = false; const generation = editorGeneration; setSaveStatus('Saving…');
  try {
    let result;
    if (editingId) result = await supabase.from('notes').update(payload).eq('id', editingId).eq('user_id', currentSession.user.id);
    else { result = await supabase.from('notes').insert(payload).select('id').single(); if (!result.error && result.data?.id && generation === editorGeneration) { editingId = result.data.id; document.getElementById('deleteNoteButton').hidden = false; document.getElementById('noteEditorTitle').textContent = 'Edit Entry'; } }
    if (result.error) throw result.error;
    if (generation === editorGeneration) { setSaveStatus('Saved'); if (!quiet) notify('Entry saved.'); await loadNotes(); }
    return true;
  } catch (error) { setSaveStatus('Save failed — retrying'); if (!quiet) notify(error.message || 'Could not save the entry.'); return false; }
  finally { autosaveInFlight = false; if (autosaveDirty && !noteForm.hidden) scheduleAutosave(250); }
}
function scheduleAutosave(delay = 900) { clearTimeout(autosaveTimer); autosaveDirty = true; setSaveStatus('Unsaved changes'); autosaveTimer = setTimeout(() => persistEditor({quiet:true}), delay); }

// SpamEX: manually supplied offers, user-scoped Supabase storage, no automatic outreach.
function normaliseOffer(value) {
  return String(value || '').toLocaleLowerCase('en-GB').replace(/https?:\/\/\S+/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}
function escapeSpam(value) { return escapeText(value); }
function renderSpamEX() {
  const query = document.getElementById('spamExSearch').value.trim().toLocaleLowerCase('en-GB');
  const items = spamExOffers.filter(item => (spamExFilter === 'all' || item.status === spamExFilter) && (!query || `${item.source_label} ${item.raw_text}`.toLocaleLowerCase('en-GB').includes(query)));
  spamExList.innerHTML = '';
  if (!items.length) {
    spamExState.hidden = false;
    spamExState.textContent = spamExOffers.length ? 'No offers match this filter.' : 'No offers yet. Paste your first authorised B2P offer above.';
    return;
  }
  spamExState.hidden = true;
  spamExList.innerHTML = items.map(item => `<article class="spamex-card" data-id="${escapeSpam(item.id)}"><div class="spamex-card-head"><div><h3>${escapeSpam(item.source_label || 'Freight offer')}</h3><div class="spamex-meta">Added ${escapeSpam(formatDate(item.created_at))}</div></div><span class="spamex-status ${escapeSpam(item.status)}">${item.status === 'new' ? 'New' : item.status === 'reviewed' ? 'Reviewed' : 'Blacklist'}</span></div><p class="spamex-body">${escapeSpam(item.raw_text)}</p><div class="spamex-actions">${item.status !== 'reviewed' ? '<button data-spam-action="reviewed" type="button">Mark reviewed</button>' : '<button data-spam-action="new" type="button">Move to new</button>'}${item.status !== 'blacklist' ? '<button data-spam-action="blacklist" type="button">Add to blacklist</button>' : '<button data-spam-action="new" type="button">Remove from blacklist</button>'}<button data-spam-action="delete" type="button">Delete</button></div></article>`).join('');
}
async function loadSpamEX() {
  if (!supabase || !currentSession?.user) return;
  spamExState.hidden = false; spamExState.textContent = 'Loading offers…'; spamExList.innerHTML = '';
  const { data, error } = await supabase.from('spamex_offers').select('*').eq('user_id', currentSession.user.id).order('created_at', { ascending: false });
  if (error) { spamExState.textContent = error.message.includes('spamex_offers') ? 'SpamEX database table is not installed yet. Run the supplied Supabase SQL migration, then reload this module.' : `Could not load offers: ${error.message}`; return; }
  spamExOffers = data || []; renderSpamEX();
}
function showSpamEX() {
  workspaceContent.hidden = true; logisticsScreen.hidden = true; spamExScreen.hidden = false;
  window.scrollTo(0, 0); loadSpamEX();
}

// Main navigation and login
 document.getElementById('openAuth').addEventListener('click', () => {
  if (currentSession?.user) { showPrivateView(); renderAuthenticatedState(); } else openLogin();
});
document.getElementById('closeAuth').addEventListener('click', closeLogin);
document.getElementById('openLogistics').addEventListener('click', showLogistics);
document.getElementById('openSpamEX').addEventListener('click', showSpamEX);
document.getElementById('backFromSpamEX').addEventListener('click', showWorkspace);
document.getElementById('backToWorkspace').addEventListener('click', showWorkspace);
overlay.addEventListener('click', event => { if (event.target === overlay) closeLogin(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeLogin(); });
workspaceNav.addEventListener('click', () => {
  if (currentSession?.user) { showPrivateView(); renderAuthenticatedState(); }
  else openLogin();
});
translatorNav.addEventListener('click', showPublicView);
workspaceSubnav.addEventListener('click', event => {
  const button = event.target.closest('[data-workspace-section]');
  if (!button) return;
  const section = button.dataset.workspaceSection;
  if (section === 'assistant') { showPrivateView(); showLogistics(); }
  else if (section === 'spamex') { showPrivateView(); showSpamEX(); }
  else if (section === 'rates') { showPrivateView(); showWorkspace(); notify('Rate Analysis is coming soon.'); }
});
loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  const email = document.getElementById('loginEmail').value.trim();
  const password = document.getElementById('loginPassword').value;
  if (!supabase) { showMessage('Authentication is not configured yet. Check the Supabase settings in Cloudflare.', true); return; }
  const submit = loginForm.querySelector('button[type="submit"]');
  submit.disabled = true; submit.textContent = 'Checking access…'; showMessage('Checking your details…');
  try {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    currentSession = data.session; closeLogin(); showPrivateView(); renderAuthenticatedState();
  } catch (error) { showMessage(error.message || 'Sign-in failed. Check your email and password.', true); }
  finally { submit.disabled = false; submit.innerHTML = 'Sign in <span>→</span>'; }
});
logoutButton.addEventListener('click', async () => {
  if (supabase) await supabase.auth.signOut();
  currentSession = null; showPublicView();
});

// SpamEX interactions
 document.getElementById('spamExForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!supabase || !currentSession?.user) return notify('Sign in to use SpamEX.');
  const rawText = document.getElementById('spamExText').value.trim();
  const sourceLabel = document.getElementById('spamExSource').value.trim();
  const normalizedText = normaliseOffer(rawText);
  if (normalizedText.length < 12) return notify('Add more offer details before saving.');
  const submit = document.getElementById('addSpamExOffer'); submit.disabled = true; submit.textContent = 'Checking…';
  try {
    const { data: existing, error: findError } = await supabase.from('spamex_offers').select('id').eq('user_id', currentSession.user.id).eq('normalized_text', normalizedText).limit(1);
    if (findError) throw findError;
    if (existing?.length) { notify('Duplicate detected — this offer is already saved.'); return; }
    const { error } = await supabase.from('spamex_offers').insert({ user_id: currentSession.user.id, source_label: sourceLabel || 'Freight offer', raw_text: rawText, normalized_text: normalizedText, status: 'new' });
    if (error) { if (error.code === '23505') { notify('Duplicate detected — this offer is already saved.'); return; } throw error; }
    document.getElementById('spamExForm').reset(); await loadSpamEX(); notify('Offer added to review.');
  } catch (error) { notify(error.message || 'Could not save this offer.'); }
  finally { submit.disabled = false; submit.textContent = '＋ Add to review'; }
});
document.getElementById('spamExSearch').addEventListener('input', renderSpamEX);
document.querySelectorAll('[data-spam-filter]').forEach(button => button.addEventListener('click', () => {
  spamExFilter = button.dataset.spamFilter;
  document.querySelectorAll('[data-spam-filter]').forEach(tab => tab.classList.toggle('active', tab === button));
  renderSpamEX();
}));
spamExList.addEventListener('click', async event => {
  const button = event.target.closest('button[data-spam-action]'); if (!button) return;
  const card = button.closest('.spamex-card'); const item = spamExOffers.find(entry => entry.id === card?.dataset.id); if (!item) return;
  const action = button.dataset.spamAction;
  if (action === 'delete') {
    if (!confirm('Delete this offer permanently?')) return;
    const { error } = await supabase.from('spamex_offers').delete().eq('id', item.id).eq('user_id', currentSession.user.id);
    if (error) return notify(error.message); notify('Offer deleted.');
  } else {
    const { error } = await supabase.from('spamex_offers').update({ status: action, updated_at: new Date().toISOString() }).eq('id', item.id).eq('user_id', currentSession.user.id);
    if (error) return notify(error.message); notify(action === 'blacklist' ? 'Offer added to blacklist.' : action === 'reviewed' ? 'Offer marked as reviewed.' : 'Offer moved to new.');
  }
  await loadSpamEX();
});

// Notes and message templates
 document.getElementById('newNoteButton').addEventListener('click', () => openEditor());
document.getElementById('cancelNote').addEventListener('click', closeEditor);
document.getElementById('cancelNoteBottom').addEventListener('click', closeEditor);
document.getElementById('notesSearch').addEventListener('input', renderNotes);
document.querySelectorAll('.note-tab').forEach(button => button.addEventListener('click', () => {
  activeKind = button.dataset.kind;
  document.querySelectorAll('.note-tab').forEach(tab => tab.classList.toggle('active', tab === button));
  renderNotes();
}));
notesList.addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const card = button.closest('.note-card');
  const item = notes.find(entry => entry.id === card?.dataset.id);
  if (!item) return;
  if (button.dataset.action === 'edit') openEditor(item);
  if (button.dataset.action === 'pin') { button.disabled = true; const { error } = await supabase.from('notes').update({ pinned: !item.pinned, updated_at: new Date().toISOString() }).eq('id', item.id).eq('user_id', currentSession.user.id); button.disabled = false; if (error) { notify(error.message.includes('pinned') ? 'Run the Notes update SQL migration first.' : error.message); return; } await loadNotes(); notify(item.pinned ? 'Entry unpinned.' : 'Entry pinned.'); }
  if (button.dataset.action === 'copy') {
    try { await navigator.clipboard.writeText(item.body); notify('Text copied.'); }
    catch { notify('Could not copy the text.'); }
  }
});
noteForm.addEventListener('input', event => { if (event.target.matches('#noteTitle, #noteBody, #noteCategory, #noteKind')) scheduleAutosave(); });
noteForm.addEventListener('submit', async event => {
  event.preventDefault(); clearTimeout(autosaveTimer);
  const saveButton = document.getElementById('saveNoteButton');
  saveButton.disabled = true; saveButton.textContent = 'Saving…';
  const saved = await persistEditor();
  if (saved) { noteForm.hidden = true; noteForm.reset(); editingId = null; editorGeneration++; }
  saveButton.disabled = false; saveButton.textContent = 'Save';
});
document.getElementById('deleteNoteButton').addEventListener('click', async () => {
  if (!editingId || !supabase || !currentSession?.user) return;
  if (!confirm('Delete this entry permanently? This cannot be undone.')) return;
  const id = editingId;
  const { error } = await supabase.from('notes').delete().eq('id', id).eq('user_id', currentSession.user.id);
  if (error) return notify(error.message || 'Could not delete the entry.');
  closeEditor(); await loadNotes(); notify('Entry deleted.');
});

if (!supabase) {
  authState.textContent = 'Authentication is not connected. The public translator remains available.';
  showMessage('Check the Supabase settings in Cloudflare.');
} else if (currentSession?.user) renderAuthenticatedState();
else updatePublicSignInButton();
