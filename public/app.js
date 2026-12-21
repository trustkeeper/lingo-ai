const STYLE_KEY = 'lingo-ai-selected-style-v1';
const TARGET_KEY = 'lingo-ai-target-language-v1';
const styleCards = [...document.querySelectorAll('.style-card')];
const source = document.getElementById('sourceText');
const translateBtn = document.getElementById('translateBtn');
const improveBtn = document.getElementById('improveBtn');
const targetSelect = document.getElementById('targetLanguage');
const languageTabs = [...document.querySelectorAll('.language-tabs [data-language]')];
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
  english: { name: 'English', flag: '/flags/gb.svg', placeholder: 'Your English translation will appear here...' },
  polish: { name: 'Polish', flag: '/flags/pl.svg', placeholder: 'Your Polish translation will appear here...' },
  russian: { name: 'Russian', flag: '/flags/ru.svg', placeholder: 'Your Russian translation will appear here...' },
  french: { name: 'French', flag: '/flags/fr.svg', placeholder: 'Your French translation will appear here...' },
  italian: { name: 'Italian', flag: '/flags/it.svg', placeholder: 'Your Italian translation will appear here...' }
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
  targetFlag.src = lang.flag;
  targetFlag.alt = `${lang.name} flag`;
  languageTabs.forEach(option => {
    option.setAttribute('aria-pressed', String(option.dataset.language === targetSelect.value));
  });
  if (!lastTranslation) {
    resultElement.textContent = lang.placeholder;
    resultElement.classList.add('placeholder');
  }
  localStorage.setItem(TARGET_KEY, targetSelect.value);
  resultHint.textContent = `Source language detected automatically · Target: ${lang.name}`;
}
function chooseTargetLanguage(language) {
  if (busy || !Object.hasOwn(languages, language) || language === targetSelect.value) return;
  targetSelect.value = language;
  lastTranslation = '';
  improveBtn.disabled = true;
  document.getElementById('copyTranslation').disabled = true;
  document.getElementById('checkNumbers').disabled = true;
  document.getElementById('qualityReport').hidden = true;
  if (resultElement.isContentEditable) {
    resultElement.contentEditable = 'false';
    document.getElementById('editResult').hidden = false;
    document.getElementById('saveEdit').hidden = true;
    document.getElementById('cancelEdit').hidden = true;
  }
  updateTargetUI();
  resultStatus.textContent = 'Ready for translation';
  resultStatus.classList.remove('ready');
}
languageTabs.forEach(tab => tab.addEventListener('click', () => chooseTargetLanguage(tab.dataset.language)));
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
  languageTabs.forEach(tab => { tab.disabled = value; });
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

// PDF document review and comparison (files are sent only for the current request; no server-side storage).
let selectedPdf = null;
let selectedPdf2 = null;
const pdfInput = document.getElementById('pdfInput');
const pdfCompareInput = document.getElementById('pdfCompareInput');
const pdfDropzone = document.getElementById('pdfDropzone');
const pdfSelectedFiles = document.getElementById('pdfSelectedFiles');
const pdfSecondRow = document.getElementById('pdfSecondRow');
const qaStatus = document.getElementById('qaStatus');
const qaAnswer = document.getElementById('qaAnswer');
const compareButton = document.getElementById('comparePdfs');
const askButton = document.getElementById('askPdf');
const qaPdfSource = document.getElementById('qaPdfSource');
const qaTextSource = document.getElementById('qaTextSource');
const qaSourceText = document.getElementById('qaSourceText');
const qaQuestion = document.getElementById('pdfQuestion');
const useQaPdf = document.getElementById('useQaPdf');
const useQaText = document.getElementById('useQaText');
let qaMode = 'pdf';
let qaBusy = false;
let qaInputVersion = 0;
function showQaSelectionStatus() {
  qaStatus.textContent = qaMode === 'text'
    ? (qaSourceText.value.trim() ? 'Text ready' : 'Paste your text')
    : (selectedPdf && selectedPdf2 ? 'Two PDFs selected' : (selectedPdf || selectedPdf2) ? 'PDF selected' : 'No document selected');
}
function invalidateQaResult() {
  qaInputVersion++;
  qaAnswer.hidden = true;
  if (!qaBusy) showQaSelectionStatus();
}
function selectQaMode(mode) {
  if (qaBusy || qaMode === mode) return;
  qaMode = mode;
  const textMode = mode === 'text';
  useQaText.setAttribute('aria-pressed', String(textMode));
  useQaPdf.setAttribute('aria-pressed', String(!textMode));
  qaTextSource.hidden = !textMode;
  qaPdfSource.hidden = textMode;
  compareButton.hidden = textMode;
  compareButton.disabled = textMode || !(selectedPdf && selectedPdf2);
  invalidateQaResult();
}
useQaPdf.addEventListener('click', () => selectQaMode('pdf'));
useQaText.addEventListener('click', () => selectQaMode('text'));
qaSourceText.addEventListener('input', invalidateQaResult);
qaQuestion.addEventListener('input', invalidateQaResult);

function refreshPdfSelection() {
  document.getElementById('pdfName').textContent = selectedPdf?.name || 'No first PDF';
  document.getElementById('pdfSecondName').textContent = selectedPdf2?.name || 'No second PDF';
  pdfSelectedFiles.hidden = !selectedPdf && !selectedPdf2;
  pdfSecondRow.hidden = !selectedPdf2;
  compareButton.disabled = qaBusy || qaMode === 'text' || !(selectedPdf && selectedPdf2);
  invalidateQaResult();
}
function addPdfFile(file, preferredSlot = 1) {
  if (!file) return;
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
    notify('Please choose a PDF file.'); return;
  }
  if (file.size > 8 * 1024 * 1024) { notify('Each PDF must be 8 MB or smaller.'); return; }
  let slot = preferredSlot;
  if (slot === 1 && selectedPdf && !selectedPdf2) slot = 2;
  if (slot === 2 && !selectedPdf) slot = 1;
  if (slot === 1) selectedPdf = file; else selectedPdf2 = file;
  refreshPdfSelection();
}
pdfInput.addEventListener('change', event => { addPdfFile(event.target.files?.[0], 1); event.target.value = ''; });
pdfCompareInput.addEventListener('change', event => { addPdfFile(event.target.files?.[0], 2); event.target.value = ''; });
document.getElementById('removePdf1').addEventListener('click', () => { selectedPdf = null; refreshPdfSelection(); });
document.getElementById('removePdf2').addEventListener('click', () => { selectedPdf2 = null; refreshPdfSelection(); });
pdfDropzone.addEventListener('click', event => {
  if (event.target.closest('label')) return;
  (selectedPdf ? pdfCompareInput : pdfInput).click();
});
pdfDropzone.addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); (selectedPdf ? pdfCompareInput : pdfInput).click(); }
});
pdfDropzone.addEventListener('dragover', event => {
  const hasPdf = [...(event.dataTransfer?.items || [])].some(item => item.kind === 'file' && (item.type === 'application/pdf' || item.type === ''));
  if (hasPdf) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; pdfDropzone.classList.add('drag-over'); }
});
pdfDropzone.addEventListener('dragleave', event => { if (!pdfDropzone.contains(event.relatedTarget)) pdfDropzone.classList.remove('drag-over'); });
pdfDropzone.addEventListener('drop', event => {
  const files = [...(event.dataTransfer?.files || [])];
  const pdfs = files.filter(file => file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'));
  if (!pdfs.length) return;
  event.preventDefault(); pdfDropzone.classList.remove('drag-over');
  let nextSlot = selectedPdf ? (selectedPdf2 ? 1 : 2) : 1;
  pdfs.slice(0, 2).forEach(file => { addPdfFile(file, nextSlot); nextSlot = nextSlot === 1 ? 2 : 1; });
  if (pdfs.length > 2) notify('Only two PDFs can be added at once.');
});
function cleanDocumentAnswer(value) {
  return String(value)
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/_(.*?)_/g, '$1')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/^\s*\d+[.)]\s+/gm, '• ')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`{1,3}/g, '')
    .replace(/^\s*[-*_]{3,}\s*$/gm, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function submitPdfRequest({compare = false} = {}) {
  if (qaBusy) return;
  const question = qaQuestion.value.trim();
  const textMode = qaMode === 'text';
  const text = textMode ? qaSourceText.value.trim() : '';
  const firstPdf = selectedPdf;
  const secondPdf = selectedPdf2;
  const answerTarget = targetSelect.value;
  const sourceVersion = qaInputVersion;
  if (compare && (textMode || !firstPdf || !secondPdf)) return notify('Choose two PDFs to compare.');
  if (!compare && !question) { qaQuestion.focus(); return notify('Enter a question first.'); }
  if (textMode && !text) { qaSourceText.focus(); return notify('Paste the email or order text first.'); }
  if (!textMode && !firstPdf && !secondPdf) return notify('Choose a PDF document first.');

  qaBusy = true;
  askButton.disabled = compareButton.disabled = useQaPdf.disabled = useQaText.disabled = true;
  if (!compare) askButton.querySelector('span:nth-child(2)').textContent = 'Analyzing…';
  qaStatus.textContent = compare ? 'Comparing documents…' : textMode ? 'Reading text…' : 'Reading PDF…';
  qaAnswer.hidden = true;
  try {
    const payload = { question, targetLanguage: answerTarget };
    if (textMode) payload.text = text;
    else payload.pdfDataUrl = await fileToDataUrl(firstPdf || secondPdf);
    if (compare) payload.pdfDataUrl2 = await fileToDataUrl(secondPdf);
    const endpoint = compare ? '/api/document-compare' : '/api/document-qa';
    const response = await fetchWithRetry(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await response.json().catch(() => ({}));
    if (qaInputVersion !== sourceVersion) return;
    if (!response.ok) throw new Error(data.error || `Server error (${response.status})`);
    qaAnswer.textContent = cleanDocumentAnswer(data.answer || 'No answer was returned.');
    qaAnswer.hidden = false;
    qaStatus.textContent = `${compare ? 'Comparison ready' : 'Ready'}${textMode ? '' : ' · ' + languages[answerTarget].name}`;
  } catch (error) {
    if (qaInputVersion !== sourceVersion) return;
    qaStatus.textContent = 'Could not complete';
    notify(error.message || 'Analysis failed.');
  } finally {
    qaBusy = false;
    askButton.disabled = useQaPdf.disabled = useQaText.disabled = false;
    compareButton.disabled = qaMode === 'text' || !(selectedPdf && selectedPdf2);
    askButton.querySelector('span:nth-child(2)').textContent = 'Ask AI';
    if (qaInputVersion !== sourceVersion) showQaSelectionStatus();
  }
}
askButton.addEventListener('click', () => submitPdfRequest());
compareButton.addEventListener('click', () => submitPdfRequest({ compare: true }));
