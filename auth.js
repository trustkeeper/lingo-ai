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
  const configResponse = await fetch('/.netlify/functions/auth-config', { headers: { Accept: 'application/json' } });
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
    authState.textContent = `Вход выполнен: ${currentSession.user.email}. Личный кабинет подключён.`;
    authState.classList.add('authenticated');
    logoutButton.hidden = false;
  } else {
    authState.textContent = 'Для доступа к личному кабинету необходимо войти.';
    authState.classList.remove('authenticated');
    logoutButton.hidden = true;
  }
}

function escapeText(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}
function formatDate(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}
function filteredNotes() {
  const query = document.getElementById('notesSearch').value.trim().toLocaleLowerCase('ru-RU');
  return notes.filter(item => {
    const kindMatch = activeKind === 'all' || item.kind === activeKind;
    const textMatch = !query || `${item.title} ${item.body} ${item.category}`.toLocaleLowerCase('ru-RU').includes(query);
    return kindMatch && textMatch;
  });
}
function renderNotes() {
  const items = filteredNotes();
  notesList.innerHTML = '';
  if (!items.length) {
    notesState.hidden = false;
    notesState.textContent = notes.length ? 'По этому запросу ничего не найдено.' : 'Пока записей нет. Нажми «Новая запись», чтобы добавить первую заметку или шаблон.';
    return;
  }
  notesState.hidden = true;
  notesList.innerHTML = items.map(item => `
    <article class="note-card" data-id="${escapeText(item.id)}">
      <div class="note-card-top"><div>
        <h3>${escapeText(item.title)}</h3>
        <div class="note-meta"><span class="note-chip">${item.kind === 'template' ? 'Шаблон сообщения' : 'Заметка'}</span><span class="note-chip">${escapeText(item.category || 'Без категории')}</span><span class="note-date">${escapeText(formatDate(item.updated_at))}</span></div>
      </div><div class="note-card-actions"><button class="small-action" data-action="copy" type="button">Копировать</button><button class="small-action" data-action="edit" type="button">Изменить</button></div></div>
      <p class="note-body">${escapeText(item.body)}</p>
    </article>`).join('');
}
async function loadNotes() {
  if (!supabase || !currentSession?.user) return;
  notesState.hidden = false;
  notesState.textContent = 'Загружаем записи…';
  notesList.innerHTML = '';
  const { data, error } = await supabase.from('notes').select('*').eq('user_id', currentSession.user.id).order('updated_at', { ascending: false });
  if (error) {
    notesState.textContent = error.message.includes('kind') ? 'Нужно выполнить SQL-обновление базы данных для поддержки типов записей. Инструкция будет следующим шагом.' : `Не удалось загрузить записи: ${error.message}`;
    return;
  }
  notes = data || [];
  renderNotes();
}
function openEditor(item = null) {
  editingId = item?.id || null;
  document.getElementById('noteEditorTitle').textContent = editingId ? 'Изменить запись' : 'Новая запись';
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
  if (!supabase) { showMessage('Авторизация ещё не настроена. Проверь настройки Supabase в Netlify.', true); return; }
  const submit = loginForm.querySelector('button[type="submit"]');
  submit.disabled = true; submit.textContent = 'Проверяем доступ…'; showMessage('Проверяем данные…');
  try {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    currentSession = data.session; closeLogin(); showPrivateView(); renderAuthenticatedState();
  } catch (error) { showMessage(error.message || 'Не удалось войти. Проверь почту и пароль.', true); }
  finally { submit.disabled = false; submit.innerHTML = 'Войти в кабинет <span>→</span>'; }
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
    try { await navigator.clipboard.writeText(item.body); notify('Текст скопирован'); }
    catch { notify('Не удалось скопировать текст'); }
  }
});
noteForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!supabase || !currentSession?.user) return notify('Сначала войди в аккаунт');
  const saveButton = document.getElementById('saveNoteButton');
  const payload = {
    user_id: currentSession.user.id,
    kind: document.getElementById('noteKind').value,
    category: document.getElementById('noteCategory').value.trim() || 'Без категории',
    title: document.getElementById('noteTitle').value.trim(),
    body: document.getElementById('noteBody').value.trim(),
    updated_at: new Date().toISOString()
  };
  if (!payload.title || !payload.body) return notify('Заполни название и текст');
  const wasEditing = Boolean(editingId);
  saveButton.disabled = true; saveButton.textContent = 'Сохраняем…';
  try {
    let result;
    if (wasEditing) result = await supabase.from('notes').update(payload).eq('id', editingId).eq('user_id', currentSession.user.id);
    else result = await supabase.from('notes').insert(payload);
    if (result.error) throw result.error;
    closeEditor(); await loadNotes(); notify(wasEditing ? 'Запись обновлена' : 'Запись сохранена');
  } catch (error) {
    notify(error.message || 'Не удалось сохранить запись');
  } finally { saveButton.disabled = false; saveButton.textContent = 'Сохранить'; }
});
document.getElementById('deleteNoteButton').addEventListener('click', async () => {
  if (!editingId || !supabase || !currentSession?.user) return;
  if (!confirm('Удалить эту запись без возможности восстановления?')) return;
  const id = editingId;
  const { error } = await supabase.from('notes').delete().eq('id', id).eq('user_id', currentSession.user.id);
  if (error) return notify(error.message || 'Не удалось удалить запись');
  closeEditor(); await loadNotes(); notify('Запись удалена');
});

if (!supabase) {
  authState.textContent = 'Авторизация не подключена. Переводчик продолжает работать публично.';
  showMessage('Проверь настройки Supabase в Netlify.');
} else if (currentSession?.user) renderAuthenticatedState();
