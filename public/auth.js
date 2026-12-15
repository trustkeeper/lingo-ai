import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const overlay = document.getElementById('authOverlay');
const authMessage = document.getElementById('authMessage');
const loginForm = document.getElementById('loginForm');
const privateView = document.getElementById('privateView');
const publicShell = document.querySelector('.app-shell');
const authState = document.getElementById('authState');
const logoutButton = document.getElementById('logoutButton');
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
  publicShell.hidden = true;
  privateView.hidden = false;
  workspaceContent.hidden = false;
  logisticsScreen.hidden = true;
  window.scrollTo(0, 0);
}
function showPublicView() {
  privateView.hidden = true;
  publicShell.hidden = false;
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
      if (sessionNow && !privateView.hidden && !logisticsScreen.hidden) loadNotes();
    });
  }
} catch (error) {
  console.error('Auth configuration unavailable:', error);
}

function renderAuthenticatedState() {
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
  });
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
      </div><div class="note-card-actions"><button class="small-action" data-action="copy" type="button">Copy</button><button class="small-action" data-action="edit" type="button">Edit</button></div></div>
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
  noteForm.hidden = false;
  noteForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
  document.getElementById('noteTitle').focus();
}
function closeEditor() { noteForm.reset(); noteForm.hidden = true; editingId = null; }

// Main navigation and login
 document.getElementById('openAuth').addEventListener('click', () => {
  if (currentSession?.user) { showPrivateView(); renderAuthenticatedState(); } else openLogin();
});
document.getElementById('closeAuth').addEventListener('click', closeLogin);
document.getElementById('backToTranslator').addEventListener('click', showPublicView);
document.getElementById('openLogistics').addEventListener('click', showLogistics);
document.getElementById('backToWorkspace').addEventListener('click', showWorkspace);
overlay.addEventListener('click', event => { if (event.target === overlay) closeLogin(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeLogin(); });
document.querySelector('[data-view="private"]').addEventListener('click', () => {
  if (currentSession?.user) { showPrivateView(); renderAuthenticatedState(); } else openLogin();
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
  if (button.dataset.action === 'copy') {
    try { await navigator.clipboard.writeText(item.body); notify('Text copied.'); }
    catch { notify('Could not copy the text.'); }
  }
});
noteForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!supabase || !currentSession?.user) return notify('Please sign in first.');
  const saveButton = document.getElementById('saveNoteButton');
  const payload = {
    user_id: currentSession.user.id,
    kind: document.getElementById('noteKind').value,
    category: document.getElementById('noteCategory').value.trim() || 'Uncategorised',
    title: document.getElementById('noteTitle').value.trim(),
    body: document.getElementById('noteBody').value.trim(),
    updated_at: new Date().toISOString()
  };
  if (!payload.title || !payload.body) return notify('Enter both a title and content.');
  const wasEditing = Boolean(editingId);
  saveButton.disabled = true; saveButton.textContent = 'Saving…';
  try {
    let result;
    if (wasEditing) result = await supabase.from('notes').update(payload).eq('id', editingId).eq('user_id', currentSession.user.id);
    else result = await supabase.from('notes').insert(payload);
    if (result.error) throw result.error;
    closeEditor(); await loadNotes(); notify(wasEditing ? 'Entry updated.' : 'Entry saved.');
  } catch (error) {
    notify(error.message || 'Could not save the entry.');
  } finally { saveButton.disabled = false; saveButton.textContent = 'Save'; }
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
