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
  logisticsScreen.hidden = false;
  window.scrollTo(0, 0);
  loadNotes();
}
function showWorkspace() {
  logisticsScreen.hidden = true;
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

// Main navigation and login
 document.getElementById('openAuth').addEventListener('click', () => {
  if (currentSession?.user) { showPrivateView(); renderAuthenticatedState(); } else openLogin();
});
document.getElementById('closeAuth').addEventListener('click', closeLogin);
document.getElementById('openLogistics').addEventListener('click', showLogistics);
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
  else if (section === 'spamex') { showPrivateView(); showWorkspace(); notify('SpamEX is being prepared.'); }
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
