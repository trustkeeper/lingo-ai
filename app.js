const STYLE_KEY = 'lingo-ai-selected-style-v1';
const styleCards = [...document.querySelectorAll('.style-card')];
const source = document.getElementById('sourceText');
const translateBtn = document.getElementById('translateBtn');
const improveBtn = document.getElementById('improveBtn');
const englishResult = document.getElementById('englishResult');
const polishResult = document.getElementById('polishResult');
const resultStatus = document.getElementById('resultStatus');
const resultHint = document.getElementById('resultHint');
const toast = document.getElementById('toast');
let selectedStyle = localStorage.getItem(STYLE_KEY) || 'business';
let lastSource = '';
let lastEnglish = '';
let lastPolish = '';
let busy = false;

function selectStyle(style) {
  selectedStyle = style;
  localStorage.setItem(STYLE_KEY, style);
  styleCards.forEach(card => card.classList.toggle('selected', card.dataset.style === style));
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
  notify.timer = setTimeout(() => toast.classList.remove('show'), 2400);
}
async function copyText(text, label) {
  if (!text) return notify('Пока нечего копировать');
  try { await navigator.clipboard.writeText(text); }
  catch {
    const area = document.createElement('textarea'); area.value = text; document.body.appendChild(area); area.select(); document.execCommand('copy'); area.remove();
  }
  notify(`${label}: скопировано`);
}
document.getElementById('copySource').addEventListener('click', () => copyText(source.value.trim(), 'Исходный текст'));
document.getElementById('clearSource').addEventListener('click', () => { source.value=''; source.dispatchEvent(new Event('input')); source.focus(); });
document.querySelectorAll('[data-copy]').forEach(button => button.addEventListener('click', () => copyText(button.dataset.copy === 'english' ? lastEnglish : lastPolish, button.dataset.copy === 'english' ? 'English' : 'Polski')));

function setBusy(value, label) {
  busy = value;
  translateBtn.disabled = value;
  improveBtn.disabled = value || (!lastEnglish && !lastPolish);
  translateBtn.querySelector('span:nth-child(2)').textContent = value ? label : 'Перевести и улучшить';
  resultStatus.textContent = value ? 'AI работает…' : (lastEnglish && lastPolish ? 'Готово' : 'Ожидает текст');
  resultStatus.classList.toggle('ready', !value && !!lastEnglish && !!lastPolish);
}
function showResults(data) {
  lastEnglish = String(data.english || '').trim();
  lastPolish = String(data.polish || '').trim();
  englishResult.textContent = lastEnglish || 'Не удалось получить английский перевод.';
  polishResult.textContent = lastPolish || 'Nie udało się uzyskać polskiego tłumaczenia.';
  englishResult.classList.toggle('placeholder', !lastEnglish);
  polishResult.classList.toggle('placeholder', !lastPolish);
  document.querySelector('[data-copy="english"]').disabled = !lastEnglish;
  document.querySelector('[data-copy="polish"]').disabled = !lastPolish;
  improveBtn.disabled = !lastEnglish && !lastPolish;
  resultHint.textContent = data.detectedLanguage ? `Определён язык: ${data.detectedLanguage}` : 'Перевод готов';
  resultStatus.textContent = 'Готово'; resultStatus.classList.add('ready');
}
async function requestAI(action) {
  if (busy) return;
  const text = action === 'improve' ? `${lastEnglish}\n\n${lastPolish}` : source.value.trim();
  if (!text) return notify('Сначала добавь текст для перевода');
  if (action === 'translate') lastSource = text;
  setBusy(true, action === 'improve' ? 'Улучшаем…' : 'Переводим…');
  resultHint.textContent = 'Пожалуйста, подожди…';
  try {
    const response = await fetch('/.netlify/functions/translate', {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ action, text: action === 'improve' ? lastSource : text, english: lastEnglish, polish: lastPolish, style: selectedStyle })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Ошибка сервера (${response.status})`);
    showResults(data);
  } catch (error) {
    resultHint.textContent = error.message || 'Не удалось выполнить запрос';
    resultStatus.textContent = 'Ошибка'; resultStatus.classList.remove('ready');
    notify(error.message || 'Ошибка перевода');
  } finally { setBusy(false); }
}
translateBtn.addEventListener('click', () => requestAI('translate'));
improveBtn.addEventListener('click', () => requestAI('improve'));
source.addEventListener('keydown', event => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') requestAI('translate'); });
