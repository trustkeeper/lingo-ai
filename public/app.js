const STYLE_KEY = 'lingo-ai-selected-style-v1';
const styleCards = [...document.querySelectorAll('.style-card')];
const source = document.getElementById('sourceText');
const translateBtn = document.getElementById('translateBtn');
const improveBtn = document.getElementById('improveBtn');
const imageInput = document.getElementById('imageInput');
const imagePreview = document.getElementById('imagePreview');
const imagePreviewImg = document.getElementById('imagePreviewImg');
const imageFileName = document.getElementById('imageFileName');
const resultElements = {
  english: document.getElementById('englishResult'),
  polish: document.getElementById('polishResult'),
  russian: document.getElementById('russianResult')
};
const placeholders = {
  english: 'Your improved English version will appear here...',
  polish: 'Your improved Polish version will appear here...',
  russian: 'Your improved Russian version will appear here...'
};
const resultStatus = document.getElementById('resultStatus');
const resultHint = document.getElementById('resultHint');
const toast = document.getElementById('toast');
let selectedStyle = localStorage.getItem(STYLE_KEY) || 'business';
if (selectedStyle === 'hard') selectedStyle = 'assertive';
let lastSource = '';
let lastResults = { english: '', polish: '', russian: '' };
let selectedImage = null;
let selectedImageUrl = '';
let busy = false;

function selectStyle(style) {
  selectedStyle = ['business', 'assertive', 'friendly', 'formal'].includes(style) ? style : 'business';
  localStorage.setItem(STYLE_KEY, selectedStyle);
  styleCards.forEach(card => card.classList.toggle('selected', card.dataset.style === selectedStyle));
}
selectStyle(selectedStyle);
styleCards.forEach(card => card.addEventListener('click', () => selectStyle(card.dataset.style)));

source.addEventListener('input', () => {
  document.getElementById('charCount').textContent = `${source.value.length.toLocaleString('en-US')} characters`;
});

function notify(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => toast.classList.remove('show'), 2800);
}

async function copyText(text, label) {
  if (!text) return notify('There is nothing to copy yet.');
  try { await navigator.clipboard.writeText(text); }
  catch {
    const area = document.createElement('textarea');
    area.value = text; area.style.position = 'fixed'; area.style.opacity = '0';
    document.body.appendChild(area); area.select();
    const copied = document.execCommand('copy'); area.remove();
    if (!copied) return notify('Could not copy the text.');
  }
  notify(`${label} copied.`);
}

function clearImage() {
  selectedImage = null;
  if (selectedImageUrl) URL.revokeObjectURL(selectedImageUrl);
  selectedImageUrl = '';
  imageInput.value = '';
  imagePreview.hidden = true;
  imagePreviewImg.removeAttribute('src');
  imageFileName.textContent = '';
}

document.getElementById('removeImage').addEventListener('click', clearImage);

function useImageFile(file) {
  if (!file) return;
  const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  if (!allowed.includes(file.type)) return notify('Please use a JPG, PNG, WEBP or GIF image.');
  if (file.size > 4 * 1024 * 1024) return notify('The image must be 4 MB or smaller.');
  selectedImage = file;
  imageInput.value = '';
  if (selectedImageUrl) URL.revokeObjectURL(selectedImageUrl);
  selectedImageUrl = URL.createObjectURL(file);
  imagePreviewImg.src = selectedImageUrl;
  imageFileName.textContent = file.name || 'Pasted image';
  imagePreview.hidden = false;
  notify('Image attached. Press Translate & Improve to read and translate it.');
}

imageInput.addEventListener('change', () => useImageFile(imageInput.files?.[0]));

// Allow image files to be dropped directly onto the text input.
source.addEventListener('dragover', event => {
  if ([...(event.dataTransfer?.items || [])].some(item => item.kind === 'file' && item.type.startsWith('image/'))) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    source.classList.add('image-drag-over');
  }
});
source.addEventListener('dragleave', event => {
  if (!source.contains(event.relatedTarget)) source.classList.remove('image-drag-over');
});
source.addEventListener('drop', event => {
  const files = [...(event.dataTransfer?.files || [])];
  const image = files.find(file => file.type.startsWith('image/'));
  if (!image) return;
  event.preventDefault();
  source.classList.remove('image-drag-over');
  useImageFile(image);
});

// Allow screenshots and copied image files to be pasted with Cmd+V / Ctrl+V.
source.addEventListener('paste', event => {
  const items = [...(event.clipboardData?.items || [])];
  const imageItem = items.find(item => item.kind === 'file' && item.type.startsWith('image/'));
  const image = imageItem?.getAsFile();
  if (image) {
    event.preventDefault();
    useImageFile(image);
  }
});

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.readAsDataURL(file);
  });
}

document.getElementById('copySource').addEventListener('click', () => copyText(source.value, 'Source text'));
document.getElementById('clearSource').addEventListener('click', () => {
  source.value = '';
  source.dispatchEvent(new Event('input'));
  clearImage();
  lastSource = '';
  lastResults = { english: '', polish: '', russian: '' };
  Object.entries(resultElements).forEach(([key, element]) => {
    element.textContent = placeholders[key];
    element.classList.add('placeholder');
    document.querySelector(`[data-copy="${key}"]`).disabled = true;
  });
  improveBtn.disabled = true;
  resultStatus.textContent = 'Waiting for input';
  resultStatus.classList.remove('ready');
  resultHint.textContent = 'Choose a style and enter your text';
  source.focus();
});

document.querySelectorAll('[data-copy]').forEach(button => {
  button.addEventListener('click', () => {
    const language = button.dataset.copy;
    const label = language === 'english' ? 'English' : language === 'polish' ? 'Polish' : 'Russian';
    copyText(lastResults[language], label);
  });
});

function setBusy(value, label) {
  busy = value;
  translateBtn.disabled = value;
  improveBtn.disabled = value || !Object.values(lastResults).some(Boolean);
  translateBtn.querySelector('span:nth-child(2)').textContent = value ? label : 'Translate & Improve';
  resultStatus.textContent = value ? 'AI is working…' : (Object.values(lastResults).every(Boolean) ? 'Ready' : 'Waiting for input');
  resultStatus.classList.toggle('ready', !value && Object.values(lastResults).every(Boolean));
}

function showResults(data) {
  for (const language of ['english', 'polish', 'russian']) {
    lastResults[language] = String(data[language] || '').trim();
    resultElements[language].textContent = lastResults[language] || 'This language version could not be generated.';
    resultElements[language].classList.toggle('placeholder', !lastResults[language]);
    document.querySelector(`[data-copy="${language}"]`).disabled = !lastResults[language];
  }
  improveBtn.disabled = !Object.values(lastResults).some(Boolean);
  resultHint.textContent = data.detectedLanguage ? `Detected source language: ${data.detectedLanguage}` : 'All three language versions are ready.';
  resultStatus.textContent = 'Ready';
  resultStatus.classList.add('ready');
}

async function requestAI(action) {
  if (busy) return;
  const text = action === 'improve' ? lastSource : source.value;
  if (!text.trim() && !selectedImage && action !== 'improve') return notify('Enter text or upload an image first.');
  if (action === 'improve' && !text.trim()) return notify('Translate your text first.');
  if (action === 'translate') lastSource = text;
  setBusy(true, action === 'improve' ? 'Improving…' : (selectedImage ? 'Reading & translating…' : 'Translating…'));
  resultHint.textContent = 'Please wait…';
  try {
    const imageDataUrl = selectedImage && action === 'translate' ? await fileToDataUrl(selectedImage) : null;
    const response = await fetch('/api/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action,
        text,
        imageDataUrl,
        english: lastResults.english,
        polish: lastResults.polish,
        russian: lastResults.russian,
        style: selectedStyle
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Server error (${response.status}).`);
    if (selectedImage && action === 'translate') {
      source.value = String(data.extractedText || '');
      source.dispatchEvent(new Event('input'));
      lastSource = source.value;
      clearImage();
    }
    showResults(data);
  } catch (error) {
    resultHint.textContent = error.message || 'The request could not be completed.';
    resultStatus.textContent = 'Error';
    resultStatus.classList.remove('ready');
    notify(error.message || 'Translation failed.');
  } finally { setBusy(false); }
}

translateBtn.addEventListener('click', () => requestAI('translate'));
improveBtn.addEventListener('click', () => requestAI('improve'));
source.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') requestAI('translate');
});
