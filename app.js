const STYLE_KEY = 'lingo-ai-selected-style-v1';
const styleCards = [...document.querySelectorAll('.style-card')];
const source = document.getElementById('sourceText');
const translateBtn = document.getElementById('translateBtn');
const improveBtn = document.getElementById('improveBtn');
const resultElements = {
  english: document.getElementById('englishResult'),
  polish: document.getElementById('polishResult'),
  russian: document.getElementById('russianResult')
};
const resultStatus = document.getElementById('resultStatus');
const resultHint = document.getElementById('resultHint');
const toast = document.getElementById('toast');
let selectedStyle = localStorage.getItem(STYLE_KEY) || 'business';
if (selectedStyle === 'hard') selectedStyle = 'assertive'; // migrate the previous style identifier
let lastSource = '';
let lastResults = { english: '', polish: '', russian: '' };
let busy = false;

function selectStyle(style) {
  selectedStyle = ['business', 'assertive', 'friendly', 'formal'].includes(style) ? style : 'business';
  localStorage.setItem(STYLE_KEY, selectedStyle);
  styleCards.forEach(card => card.classList.toggle('selected', card.dataset.style === selectedStyle));
}
selectStyle(selectedStyle);
styleCards.forEach(card => card.addEventListener('click', () => selectStyle(card.dataset.style)));

source.addEventListener('input', () => {
  document.getElementById('charCount').textContent = `${source.value.length.toLocaleString('ru-RU')} символов`;
});

function notify(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => toast.classList.remove('show'), 2600);
}

async function copyText(text, label) {
  if (!text) return notify('Пока нечего копировать');
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    if (!copied) return notify('Не удалось скопировать текст');
  }
  notify(`${label}: скопировано`);
}

document.getElementById('copySource').addEventListener('click', () => copyText(source.value.trim(), 'Исходный текст'));
document.getElementById('clearSource').addEventListener('click', () => {
  source.value = '';
  source.dispatchEvent(new Event('input'));
  lastSource = '';
  lastResults = { english: '', polish: '', russian: '' };
  Object.entries(resultElements).forEach(([key, element]) => {
    element.textContent = key === 'english' ? 'Your improved English version will appear here...' : key === 'polish' ? 'Tutaj pojawi się naturalna polska wersja...' : 'Здесь появится улучшенная русская версия...';
    element.classList.add('placeholder');
    document.querySelector(`[data-copy="${key}"]`).disabled = true;
  });
  improveBtn.disabled = true;
  resultStatus.textContent = 'Ожидает текст';
  resultStatus.classList.remove('ready');
  resultHint.textContent = 'Выбери стиль и добавь исходный текст';
  source.focus();
});

document.querySelectorAll('[data-copy]').forEach(button => {
  button.addEventListener('click', () => {
    const language = button.dataset.copy;
    const label = language === 'english' ? 'English' : language === 'polish' ? 'Polski' : 'Русский';
    copyText(lastResults[language], label);
  });
});

function setBusy(value, label) {
  busy = value;
  translateBtn.disabled = value;
  improveBtn.disabled = value || !Object.values(lastResults).some(Boolean);
  translateBtn.querySelector('span:nth-child(2)').textContent = value ? label : 'Перевести и улучшить';
  resultStatus.textContent = value ? 'AI работает…' : (Object.values(lastResults).every(Boolean) ? 'Готово' : 'Ожидает текст');
  resultStatus.classList.toggle('ready', !value && Object.values(lastResults).every(Boolean));
}

function showResults(data) {
  for (const language of ['english', 'polish', 'russian']) {
    lastResults[language] = String(data[language] || '').trim();
    resultElements[language].textContent = lastResults[language] || 'Не удалось получить эту языковую версию.';
    resultElements[language].classList.toggle('placeholder', !lastResults[language]);
    document.querySelector(`[data-copy="${language}"]`).disabled = !lastResults[language];
  }
  improveBtn.disabled = !Object.values(lastResults).some(Boolean);
  resultHint.textContent = data.detectedLanguage ? `Определён исходный язык: ${data.detectedLanguage}` : 'Три языковые версии готовы';
  resultStatus.textContent = 'Готово';
  resultStatus.classList.add('ready');
}

async function requestAI(action) {
  if (busy) return;
  const text = action === 'improve' ? lastSource : source.value.trim();
  if (!text) return notify('Сначала добавь текст для перевода');
  if (action === 'translate') lastSource = text;
  setBusy(true, action === 'improve' ? 'Улучшаем…' : 'Переводим…');
  resultHint.textContent = 'Пожалуйста, подожди…';
  try {
    const response = await fetch('/.netlify/functions/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action,
        text,
        english: lastResults.english,
        polish: lastResults.polish,
        russian: lastResults.russian,
        style: selectedStyle
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Ошибка сервера (${response.status})`);
    showResults(data);
  } catch (error) {
    resultHint.textContent = error.message || 'Не удалось выполнить запрос';
    resultStatus.textContent = 'Ошибка';
    resultStatus.classList.remove('ready');
    notify(error.message || 'Ошибка перевода');
  } finally {
    setBusy(false);
  }
}

translateBtn.addEventListener('click', () => requestAI('translate'));
improveBtn.addEventListener('click', () => requestAI('improve'));
source.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') requestAI('translate');
});
