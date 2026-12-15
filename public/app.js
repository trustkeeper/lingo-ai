const STYLE_KEY = 'lingo-ai-selected-style-v1';
const TARGET_KEY = 'lingo-ai-target-language-v1';
const styleCards = [...document.querySelectorAll('.style-card')];
const source = document.getElementById('sourceText');
const translateBtn = document.getElementById('translateBtn');
const improveBtn = document.getElementById('improveBtn');
const targetSelect = document.getElementById('targetLanguage');
const targetName = document.getElementById('targetLanguageName');
const targetFlag = document.getElementById('targetLanguageFlag');
const resultElement = document.getElementById('translationResult');
const imageInput = document.getElementById('imageInput');
const imagePreview = document.getElementById('imagePreview');
const imagePreviewImg = document.getElementById('imagePreviewImg');
const imageFileName = document.getElementById('imageFileName');
const resultStatus = document.getElementById('resultStatus');
const resultHint = document.getElementById('resultHint');
const toast = document.getElementById('toast');
let selectedStyle = localStorage.getItem(STYLE_KEY) || 'business';
if (selectedStyle === 'hard') selectedStyle = 'assertive';
let lastSource = '';
let lastTranslation = '';
let selectedImage = null;
let selectedImageUrl = '';
let busy = false;
const languages = {
  english: { name: 'English', flag: '🇬🇧', placeholder: 'Your English translation will appear here...' },
  polish: { name: 'Polish', flag: '🇵🇱', placeholder: 'Your Polish translation will appear here...' },
  russian: { name: 'Russian', flag: '🇷🇺', placeholder: 'Your Russian translation will appear here...' },
  french: { name: 'French', flag: '🇫🇷', placeholder: 'Your French translation will appear here...' },
  italian: { name: 'Italian', flag: '🇮🇹', placeholder: 'Your Italian translation will appear here...' }
};

function selectStyle(style) {
  selectedStyle = ['business', 'assertive', 'friendly', 'formal'].includes(style) ? style : 'business';
  localStorage.setItem(STYLE_KEY, selectedStyle);
  styleCards.forEach(card => card.classList.toggle('selected', card.dataset.style === selectedStyle));
}
selectStyle(selectedStyle);
styleCards.forEach(card => card.addEventListener('click', () => selectStyle(card.dataset.style)));

targetSelect.value = ['english', 'polish', 'russian', 'french', 'italian'].includes(localStorage.getItem(TARGET_KEY)) ? localStorage.getItem(TARGET_KEY) : 'polish';
function updateTargetUI() {
  const lang = languages[targetSelect.value] || languages.polish;
  targetName.textContent = lang.name;
  targetFlag.textContent = lang.flag;
  if (!lastTranslation) {
    resultElement.textContent = lang.placeholder;
    resultElement.classList.add('placeholder');
  }
  localStorage.setItem(TARGET_KEY, targetSelect.value);
  resultHint.textContent = `Source language detected automatically · Target: ${lang.name}`;
}
targetSelect.addEventListener('change', () => {
  lastTranslation = '';
  improveBtn.disabled = true;
  updateTargetUI();
  resultStatus.textContent = 'Ready for translation';
  resultStatus.classList.remove('ready');
});
updateTargetUI();

source.addEventListener('input', () => {
  document.getElementById('charCount').textContent = `${source.value.length.toLocaleString('en-US')} characters`;
  if (!busy && lastTranslation && source.value !== lastSource) {
    lastTranslation = ''; improveBtn.disabled = true;
    resultElement.textContent = languages[targetSelect.value].placeholder; resultElement.classList.add('placeholder');
    resultStatus.textContent = 'Text changed · translate again'; resultStatus.classList.remove('ready');
  }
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
    const area = document.createElement('textarea'); area.value = text; area.style.position = 'fixed'; area.style.opacity = '0';
    document.body.appendChild(area); area.select(); const copied = document.execCommand('copy'); area.remove();
    if (!copied) return notify('Could not copy the text.');
  }
  notify(`${label} copied.`);
}
function clearImage() {
  selectedImage = null;
  if (selectedImageUrl) URL.revokeObjectURL(selectedImageUrl);
  selectedImageUrl = ''; imageInput.value = ''; imagePreview.hidden = true;
  imagePreviewImg.removeAttribute('src'); imageFileName.textContent = '';
}
document.getElementById('removeImage').addEventListener('click', clearImage);
function useImageFile(file) {
  if (!file) return;
  const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  if (!allowed.includes(file.type)) return notify('Please use a JPG, PNG, WEBP or GIF image.');
  if (file.size > 4 * 1024 * 1024) return notify('The image must be 4 MB or smaller.');
  selectedImage = file; imageInput.value = '';
  if (selectedImageUrl) URL.revokeObjectURL(selectedImageUrl);
  selectedImageUrl = URL.createObjectURL(file); imagePreviewImg.src = selectedImageUrl;
  imageFileName.textContent = file.name || 'Pasted image'; imagePreview.hidden = false;
  notify('Image attached. Press Translate to read and translate it.');
}
imageInput.addEventListener('change', () => useImageFile(imageInput.files?.[0]));
source.addEventListener('dragover', event => {
  if ([...(event.dataTransfer?.items || [])].some(item => item.kind === 'file' && item.type.startsWith('image/'))) {
    event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; source.classList.add('image-drag-over');
  }
});
source.addEventListener('dragleave', event => { if (!source.contains(event.relatedTarget)) source.classList.remove('image-drag-over'); });
source.addEventListener('drop', event => {
  const files = [...(event.dataTransfer?.files || [])]; const image = files.find(file => file.type.startsWith('image/'));
  if (!image) return; event.preventDefault(); source.classList.remove('image-drag-over'); useImageFile(image);
});
source.addEventListener('paste', event => {
  const items = [...(event.clipboardData?.items || [])]; const image = items.find(item => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile();
  if (image) { event.preventDefault(); useImageFile(image); }
});
function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the selected image.')); reader.readAsDataURL(file);
  });
}
document.getElementById('copySource').addEventListener('click', () => copyText(source.value, 'Source text'));
document.getElementById('copyTranslation').addEventListener('click', () => copyText(lastTranslation, languages[targetSelect.value].name));
document.getElementById('clearSource').addEventListener('click', () => {
  source.value = ''; source.dispatchEvent(new Event('input')); clearImage(); lastSource = ''; lastTranslation = '';
  updateTargetUI(); improveBtn.disabled = true; resultStatus.textContent = 'Waiting for input'; resultStatus.classList.remove('ready');
  resultHint.textContent = 'Choose a target language and enter your text'; source.focus();
});
function setBusy(value, label) {
  busy = value; translateBtn.disabled = value; improveBtn.disabled = value || !lastTranslation;
  translateBtn.querySelector('span:nth-child(2)').textContent = value ? label : 'Translate';
  if (value) { resultStatus.textContent = 'AI is working…'; resultStatus.classList.remove('ready'); }
}
function showResult(data, timing = null) {
  lastTranslation = String(data.translation || '').trim();
  resultElement.textContent = lastTranslation || 'No translation was returned.';
  resultElement.classList.toggle('placeholder', !lastTranslation);
  improveBtn.disabled = !lastTranslation;
  document.getElementById('copyTranslation').disabled = !lastTranslation;
  document.getElementById('checkNumbers').disabled = !lastTranslation;
  const lang = languages[targetSelect.value];
  resultHint.textContent = `Detected source language: ${data.detectedLanguage || 'Unknown'} · Translated into ${lang.name}`;
  if (timing && Number.isFinite(timing.totalMs)) {
    const total = (timing.totalMs / 1000).toFixed(1);
    const gemini = Number.isFinite(timing.geminiMs) ? ` · AI ${(timing.geminiMs / 1000).toFixed(1)}s` : '';
    resultStatus.textContent = `Ready · ${total}s${gemini}`;
  } else resultStatus.textContent = 'Ready';
  resultStatus.classList.add('ready');
}
const HISTORY_KEY = 'lingo-ai-translation-history-v1';
function getHistory() { try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); } catch { return []; } }
function saveHistory(sourceText, translatedText, lang, style) {
  const history = getHistory();
  history.unshift({ id: `${Date.now()}-${Math.random()}`, at: new Date().toISOString(), source: sourceText.slice(0, 12000), translation: translatedText.slice(0, 12000), lang, style });
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 20))); renderHistory();
}
function renderHistory() {
  const host = document.getElementById('historyList'); const items = getHistory();
  host.innerHTML = '';
  if (!items.length) { host.textContent = 'No saved translations yet.'; return; }
  items.forEach(item => {
    const row = document.createElement('div'); row.className = 'history-item';
    const info = document.createElement('div'); const title = document.createElement('strong'); title.textContent = `${languages[item.lang]?.name || item.lang} · ${item.style}`;
    const preview = document.createElement('p'); preview.textContent = item.source.slice(0, 110);
    const date = document.createElement('small'); date.textContent = new Date(item.at).toLocaleString(); info.append(title, preview, date);
    const open = document.createElement('button'); open.className = 'small-action'; open.textContent = 'Open'; open.addEventListener('click', () => { source.value = item.source; source.dispatchEvent(new Event('input')); targetSelect.value = item.lang; updateTargetUI(); lastSource = item.source; lastTranslation = item.translation; showResult({translation:item.translation, detectedLanguage:'History'}); document.getElementById('historyPanel').hidden = true; });
    const del = document.createElement('button'); del.className = 'small-action'; del.textContent = 'Delete'; del.addEventListener('click', () => { localStorage.setItem(HISTORY_KEY, JSON.stringify(getHistory().filter(x => x.id !== item.id))); renderHistory(); });
    row.append(info, open, del); host.append(row);
  });
}
document.getElementById('historyToggle').addEventListener('click', () => { const panel=document.getElementById('historyPanel'); panel.hidden=!panel.hidden; if(!panel.hidden) renderHistory(); });
document.getElementById('clearHistory').addEventListener('click', () => { if(confirm('Delete all local translation history?')) { localStorage.removeItem(HISTORY_KEY); renderHistory(); } });
let editingOriginal = '';
document.getElementById('editResult').addEventListener('click', () => { editingOriginal=lastTranslation; resultElement.contentEditable='true'; resultElement.focus(); document.getElementById('editResult').hidden=true; document.getElementById('saveEdit').hidden=false; document.getElementById('cancelEdit').hidden=false; });
document.getElementById('saveEdit').addEventListener('click', () => { lastTranslation=resultElement.innerText; resultElement.contentEditable='false'; document.getElementById('editResult').hidden=false; document.getElementById('saveEdit').hidden=true; document.getElementById('cancelEdit').hidden=true; document.getElementById('copyTranslation').disabled=!lastTranslation; notify('Edited translation saved.'); });
document.getElementById('cancelEdit').addEventListener('click', () => { resultElement.textContent=editingOriginal; lastTranslation=editingOriginal; resultElement.contentEditable='false'; document.getElementById('editResult').hidden=false; document.getElementById('saveEdit').hidden=true; document.getElementById('cancelEdit').hidden=true; });
function keyTokens(text) { return (String(text||'').match(/(?:\b\d{1,3}(?:[ .,'’]\d{3})+(?:[.,]\d+)?\b|\b\d+(?:[.,]\d+)?\b|\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b)/gi)||[]).map(x=>x.replace(/\s/g,'')); }
document.getElementById('checkNumbers').addEventListener('click', async () => {
  if (!lastSource || !lastTranslation) return;
  const button=document.getElementById('checkNumbers'); const box=document.getElementById('qualityReport');
  button.disabled=true; button.textContent='Checking…'; box.hidden=false; box.textContent='Comparing amounts, dates, addresses, names and reference numbers…';
  try {
    const response=await fetchWithRetry('/api/verify-translation',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source:lastSource,translation:lastTranslation})});
    const data=await response.json().catch(()=>({})); if(!response.ok) throw new Error(data.error||`Server error (${response.status})`);
    box.textContent=(data.status==='ok'?'No obvious discrepancies detected. ':'Review recommended. ')+(data.findings||[]).join(' · ')+` ${data.checked||''} This is an AI-assisted check, not a legal or accounting guarantee.`;
    box.classList.toggle('warning',data.status!=='ok'||(data.findings||[]).length>0);
  } catch(error) { box.textContent=error.message||'Could not check the translation.'; box.classList.add('warning'); }
  finally { button.disabled=false; button.textContent='Check key data'; }
});

async function fetchWithRetry(url, options, maxRetries = 2) {
  for (let attempt=0;;attempt++) {
    const response = await fetch(url, options);
    if (![429, 502, 503, 504].includes(response.status) || attempt >= maxRetries) return response;
    await new Promise(resolve => setTimeout(resolve, 700 * (attempt + 1)));
  }
}

async function requestAI(action) {
  if (busy) return;
  const text = action === 'improve' ? lastSource : source.value;
  if (!text.trim() && !selectedImage && action !== 'improve') return notify('Enter text or upload an image first.');
  if (action === 'improve' && !lastTranslation) return notify('Translate your text first.');
  if (action === 'translate') lastSource = text;
  setBusy(true, action === 'improve' ? 'Improving…' : (selectedImage ? 'Reading & translating…' : 'Translating…'));
  resultHint.textContent = 'Please wait…';
  const requestStartedAt = performance.now();
  try {
    const imageDataUrl = selectedImage && action === 'translate' ? await fileToDataUrl(selectedImage) : null;
    const response = await fetchWithRetry('/api/translate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, text, imageDataUrl, targetLanguage: targetSelect.value, currentTranslation: lastTranslation, style: selectedStyle })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Server error (${response.status}).`);
    if (selectedImage && action === 'translate') {
      source.value = String(data.extractedText || ''); source.dispatchEvent(new Event('input')); lastSource = source.value; clearImage();
    }
    const totalMs = Math.round(performance.now() - requestStartedAt);
    const header = response.headers.get('X-Lingo-Gemini-Ms');
    showResult(data, { totalMs, geminiMs: header === null ? null : Number(header) });
    if (action === 'translate') saveHistory(lastSource, lastTranslation, targetSelect.value, selectedStyle);
  } catch (error) {
    resultHint.textContent = error.message || 'The request could not be completed.';
    resultStatus.textContent = 'Error'; resultStatus.classList.remove('ready'); notify(error.message || 'Translation failed.');
  } finally { setBusy(false); }
}
translateBtn.addEventListener('click', () => requestAI('translate'));
improveBtn.addEventListener('click', () => requestAI('improve'));
source.addEventListener('keydown', event => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') requestAI('translate'); });

// PDF document Q&A (PDF bytes are sent only for the current request; no server-side storage).
let selectedPdf = null;
document.getElementById('pdfInput').addEventListener('change', event => {
  const file=event.target.files?.[0]; if(!file) return;
  if(file.type!=='application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) { notify('Please choose a PDF file.'); return; }
  if(file.size>8*1024*1024) { notify('PDF files must be 8 MB or smaller.'); return; }
  selectedPdf=file; document.getElementById('pdfName').textContent=file.name; document.getElementById('qaStatus').textContent='PDF selected';
});
document.getElementById('askPdf').addEventListener('click', async () => {
  const question=document.getElementById('pdfQuestion').value.trim(); const status=document.getElementById('qaStatus'); const answer=document.getElementById('qaAnswer');
  if(!selectedPdf) return notify('Choose a PDF document first.'); if(!question) return notify('Enter a question about the document.');
  const btn=document.getElementById('askPdf'); btn.disabled=true; btn.querySelector('span:nth-child(2)').textContent='Analyzing document…'; status.textContent='Reading PDF'; answer.hidden=true;
  try {
    const pdfDataUrl=await fileToDataUrl(selectedPdf);
    const response=await fetchWithRetry('/api/document-qa',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pdfDataUrl,question,targetLanguage:targetSelect.value})});
    const data=await response.json().catch(()=>({})); if(!response.ok) throw new Error(data.error||`Server error (${response.status})`);
    answer.textContent=data.answer||'No answer was returned.'; answer.hidden=false; status.textContent=`Ready · ${(data.geminiMs/1000).toFixed(1)}s`;
  } catch(error) { status.textContent='Could not complete'; notify(error.message||'PDF analysis failed.'); }
  finally { btn.disabled=false; btn.querySelector('span:nth-child(2)').textContent='Ask about this document'; }
});
