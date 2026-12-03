import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const overlay = document.getElementById('authOverlay');
const authMessage = document.getElementById('authMessage');
const loginForm = document.getElementById('loginForm');
const privateView = document.getElementById('privateView');
const publicShell = document.querySelector('.app-shell');
const authState = document.getElementById('authState');
const logoutButton = document.getElementById('logoutButton');
let supabase = null;
let currentSession = null;

function showMessage(message, isError = false) {
  authMessage.textContent = message;
  authMessage.classList.toggle('error', isError);
}
function openLogin() {
  overlay.hidden = false;
  document.getElementById('loginEmail').focus();
}
function closeLogin() { overlay.hidden = true; }
function showPrivateView() {
  publicShell.hidden = true;
  privateView.hidden = false;
  window.scrollTo(0, 0);
}
function showPublicView() {
  privateView.hidden = true;
  publicShell.hidden = false;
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
      if (sessionNow && !privateView.hidden) renderAuthenticatedState();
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

document.getElementById('openAuth').addEventListener('click', () => {
  if (currentSession?.user) {
    showPrivateView();
    renderAuthenticatedState();
  } else {
    openLogin();
  }
});
document.getElementById('closeAuth').addEventListener('click', closeLogin);
document.getElementById('backToTranslator').addEventListener('click', showPublicView);
overlay.addEventListener('click', event => { if (event.target === overlay) closeLogin(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeLogin(); });
document.querySelector('[data-view="private"]').addEventListener('click', () => {
  if (currentSession?.user) {
    showPrivateView();
    renderAuthenticatedState();
  } else {
    openLogin();
  }
});
loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  const email = document.getElementById('loginEmail').value.trim();
  const password = document.getElementById('loginPassword').value;
  if (!supabase) {
    showMessage('Авторизация ещё не настроена. Сначала подключим Supabase и добавим URL и публичный anon key в Netlify.', true);
    return;
  }
  const submit = loginForm.querySelector('button[type="submit"]');
  submit.disabled = true;
  submit.textContent = 'Проверяем доступ…';
  showMessage('Проверяем данные…');
  try {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    currentSession = data.session;
    closeLogin();
    showPrivateView();
    renderAuthenticatedState();
  } catch (error) {
    showMessage(error.message || 'Не удалось войти. Проверь почту и пароль.', true);
  } finally {
    submit.disabled = false;
    submit.innerHTML = 'Войти в кабинет <span>→</span>';
  }
});
logoutButton.addEventListener('click', async () => {
  if (supabase) await supabase.auth.signOut();
  currentSession = null;
  showPublicView();
});

if (!supabase) {
  authState.textContent = 'Авторизация подготовлена, но ещё не подключена. Переводчик работает публично; личный кабинет останется закрытым до настройки Supabase.';
  showMessage('Сначала подключим Supabase. До этого вход не активен, а приватные разделы не показывают данные.');
} else if (currentSession?.user) {
  renderAuthenticatedState();
}
