const MAX_TEXT_CHARS = 12000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_PDF_BYTES = 8 * 1024 * 1024;
const MAX_REQUESTS_PER_MINUTE_PER_INSTANCE = 12;
const requestWindows = new Map();

const STYLE_GUIDES = {
  assertive: 'ASSERTIVE / DIRECT: Communicate a clear, firm and self-respecting position. Be decisive and direct without sounding aggressive or rude. Remove unnecessary apologies, hesitation and weak softening. State responsibility clearly only when the user has supplied supporting facts. Do not add insults, profanity, threats, legal claims, facts, deadlines or commitments that the source does not support.',
  friendly: 'FRIENDLY / NATURAL: Sound warm, relaxed and human, like a message to a good colleague or acquaintance. Use natural everyday vocabulary, not stiff corporate language. Stay confident, clear and self-respecting.',
  business: 'BUSINESS / PROFESSIONAL: Use clear, calm, confident and concise language suitable for clients, carriers, colleagues and business partners. Sound professional but natural. Avoid inflated vocabulary and bureaucratic wording.',
  formal: 'FORMAL / LEGAL: Use precise, formal, well-structured and legally careful language suitable for official correspondence, claims, contracts and disputes. Do not invent laws, legal grounds, contractual clauses, facts, admissions, deadlines or obligations. Preserve the exact meaning and degree of certainty in the source.'
};

function json(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders
    }
  });
}

function isRateLimited(ip) {
  const now = Date.now();
  const record = requestWindows.get(ip);
  if (!record || now - record.startedAt >= 60000) {
    requestWindows.set(ip, { startedAt: now, count: 1 });
    if (requestWindows.size > 500) {
      for (const [key, value] of requestWindows) if (now - value.startedAt >= 60000) requestWindows.delete(key);
    }
    return false;
  }
  record.count += 1;
  return record.count > MAX_REQUESTS_PER_MINUTE_PER_INSTANCE;
}

function parseImageDataUrl(value) {
  if (!value) return null;
  const match = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(value);
  if (!match) throw new Error('Unsupported image. Upload a JPG, PNG, WEBP or GIF file.');
  const estimatedBytes = Math.floor(match[2].length * 0.75);
  if (estimatedBytes > MAX_IMAGE_BYTES) throw new Error('The image is too large. Maximum file size is 4 MB.');
  return { mimeType: match[1], data: match[2] };
}

function parsePdfDataUrl(value) {
  if (!value) throw new Error('Choose a PDF document first.');
  const match = /^data:application\/pdf;base64,([A-Za-z0-9+/=]+)$/.exec(value);
  if (!match) throw new Error('Unsupported document. Please upload a PDF file.');
  if (Math.floor(match[1].length * 0.75) > MAX_PDF_BYTES) throw new Error('The PDF is too large. Maximum file size is 8 MB.');
  return { mimeType: 'application/pdf', data: match[1] };
}

function extractJson(value) {
  const cleaned = String(value || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try { return JSON.parse(cleaned); } catch {}
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
  throw new Error('The AI returned an unreadable response. Please try again.');
}

async function handleVerifyTranslation(request, env) {
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
  if (!env.GEMINI_API_KEY) return json(503, { error: 'AI service is not configured.' });
  let body; try { body = await request.json(); } catch { return json(400, { error: 'Invalid request body.' }); }
  const source = String(body.source || '').slice(0, MAX_TEXT_CHARS);
  const translation = String(body.translation || '').slice(0, MAX_TEXT_CHARS);
  if (!source.trim() || !translation.trim()) return json(400, { error: 'Both the source and translation are required.' });
  const prompt = `Compare the source text and its translation as a careful logistics document reviewer. Check only factual data preservation: amounts and currencies, dates and deadlines, weights and quantities, addresses and locations, company/person names, reference numbers, vehicle/registration details, phone numbers, email addresses, IBANs, payment periods, loading/unloading times and document requirements. Do not rewrite either text. Do not assume two differently formatted values are different if clearly equivalent. Return JSON only: {"status":"ok" or "review","findings":["short specific finding"],"checked":"brief summary"}. If you cannot confidently verify an item, say so in findings. Never claim a full legal or accounting audit.\n\nSOURCE:\n${source}\n\nTRANSLATION:\n${translation}`;
  try {
    const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite'; const started=Date.now();
    const upstream=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':env.GEMINI_API_KEY},body:JSON.stringify({contents:[{role:'user',parts:[{text:prompt}]}],generationConfig:{temperature:0.1,responseMimeType:'application/json',maxOutputTokens:1200}})});
    const geminiMs=Date.now()-started; const payload=await upstream.json().catch(()=>({}));
    if(!upstream.ok){if(upstream.status===429)return json(429,{error:'Gemini is temporarily busy. Please retry shortly.'});return json(502,{error:(payload?.error?.message||'The verification service returned an error.').slice(0,220)});}
    const raw=payload?.candidates?.[0]?.content?.parts?.map(x=>x.text||'').join('')||''; const parsed=extractJson(raw);
    return json(200,{status:parsed.status==='ok'?'ok':'review',findings:Array.isArray(parsed.findings)?parsed.findings.map(x=>String(x).slice(0,300)).slice(0,12):[],checked:String(parsed.checked||'Key details compared.'),geminiMs},{'X-Lingo-Gemini-Ms':String(geminiMs)});
  }catch(error){return json(502,{error:error.message||'Could not verify the translation.'});}
}

async function handleDocumentQA(request, env) {
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
  if (!env.GEMINI_API_KEY) return json(503, { error: 'AI service is not configured.' });
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (isRateLimited(ip)) return json(429, { error: 'Too many requests. Please wait a moment and try again.' });
  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > 11 * 1024 * 1024) return json(413, { error: 'The PDF request is too large. Maximum PDF size is 8 MB.' });
  let body; try { body = await request.json(); } catch { return json(400, { error: 'Invalid request body.' }); }
  let pdf; try { pdf = parsePdfDataUrl(body.pdfDataUrl); } catch (error) { return json(400, { error: error.message }); }
  const question = String(body.question || '').trim().slice(0, 1200);
  const answerLanguage = ({english:'English',polish:'Polish',russian:'Russian',french:'French',italian:'Italian'})[body.targetLanguage] || 'English';
  if (!question) return json(400, { error: 'Enter a question about the PDF.' });
  const prompt = `You are LINGO AI, a careful transport-document analyst. Read the attached PDF and answer the user's question using ONLY information explicitly present in the document.\n\nRules:\n- Do not guess, infer contractual obligations beyond the text, or invent missing details.\n- If a requested detail is absent or unclear, say: "Not specified in the document."\n- Quote exact amounts, currencies, dates, time windows, payment periods and document names accurately.\n- Distinguish loading and unloading requirements.\n- For payment terms, state the trigger (for example invoice receipt, delivery or POD) only if the document says so.\n- For original documents, state whether originals are required, which documents, recipient/address and deadline only when specified.\n- Include relevant page numbers or section headings if visible.\n- Answer in clear ${answerLanguage}. Use concise headings and bullet points. End with a short list of items that should be manually confirmed if the document is ambiguous.\n\nUSER QUESTION:\n${question}`;
  try {
    const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    const started = Date.now();
    const upstream = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }, { inline_data: { mime_type: pdf.mimeType, data: pdf.data } }] }], generationConfig: { temperature: 0.1, maxOutputTokens: 3500 } })
    });
    const geminiMs = Date.now() - started; const payload = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      if (upstream.status === 429) return json(429, { error: 'Gemini is temporarily busy or its request quota has been reached. Please retry shortly.' });
      return json(502, { error: (payload?.error?.message || 'The document analysis service returned an error.').slice(0, 240) });
    }
    const answer = payload?.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('').trim() || '';
    if (!answer) return json(502, { error: 'No readable answer was returned. Try a text-based PDF or a smaller document.' });
    return json(200, { answer, geminiMs }, { 'X-Lingo-Gemini-Ms': String(geminiMs), 'Server-Timing': `gemini;dur=${geminiMs}` });
  } catch (error) { return json(502, { error: error.message || 'Could not analyze the PDF. Please try again.' }); }
}

async function handleDocumentCompare(request, env) {
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
  if (!env.GEMINI_API_KEY) return json(503, { error: 'AI service is not configured.' });
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (isRateLimited(ip)) return json(429, { error: 'Too many requests. Please wait a moment and try again.' });
  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > 23 * 1024 * 1024) return json(413, { error: 'The combined PDF request is too large. Each PDF may be up to 8 MB.' });
  let body; try { body = await request.json(); } catch { return json(400, { error: 'Invalid request body.' }); }
  let firstPdf, secondPdf;
  try { firstPdf = parsePdfDataUrl(body.pdfDataUrl); secondPdf = parsePdfDataUrl(body.pdfDataUrl2); }
  catch (error) { return json(400, { error: error.message }); }
  const answerLanguage = ({english:'English',polish:'Polish',russian:'Russian',french:'French',italian:'Italian'})[body.targetLanguage] || 'English';
  const extraQuestion = String(body.question || '').trim().slice(0, 1200);
  const prompt = `You are LINGO AI, a precise transport-document comparison assistant. Compare the two attached PDF documents. The first attachment is DOCUMENT A; the second attachment is DOCUMENT B. Answer in clear ${answerLanguage}.\n\nCompare only information explicitly visible in the documents. Do not guess, assume or invent missing details. If a value is absent or unreadable, state "Not specified". Pay particular attention to: contracting parties and references; loading and unloading addresses and dates; cargo description, weight and loading meters; freight price and currency; payment period and the event that starts the payment term; POD/CMR and original-document requirements; loading/unloading time windows; penalties, deductions, waiting time, cancellation terms and additional charges.\n\nStructure the answer as:\n1. Key differences\n2. Terms that are identical\n3. Important changes or risks to verify\n4. Information missing from one or both documents\nUse a compact comparison table where useful. Quote exact figures, currencies, dates and periods. Clearly identify whether a difference is in Document A or Document B. Do not describe a difference unless supported by the PDFs.\n\n${extraQuestion ? `USER'S ADDITIONAL FOCUS:\n${extraQuestion}` : 'Compare all commercially important transport and payment terms.'}`;
  try {
    const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    const started = Date.now();
    const upstream = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }, { text: 'DOCUMENT A — first PDF:' }, { inline_data: { mime_type: firstPdf.mimeType, data: firstPdf.data } }, { text: 'DOCUMENT B — second PDF:' }, { inline_data: { mime_type: secondPdf.mimeType, data: secondPdf.data } }] }], generationConfig: { temperature: 0.1, maxOutputTokens: 4500 } })
    });
    const geminiMs = Date.now() - started;
    const payload = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      if (upstream.status === 429) return json(429, { error: 'Gemini is temporarily busy or its request quota has been reached. Please retry shortly.' });
      return json(502, { error: (payload?.error?.message || 'The document comparison service returned an error.').slice(0, 240) });
    }
    const answer = payload?.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('').trim() || '';
    if (!answer) return json(502, { error: 'No comparison was returned. Try text-based PDFs or smaller documents.' });
    return json(200, { answer, geminiMs }, { 'X-Lingo-Gemini-Ms': String(geminiMs), 'Server-Timing': `gemini;dur=${geminiMs}` });
  } catch (error) { return json(502, { error: error.message || 'Could not compare the PDF documents.' }); }
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  if (url.pathname === '/api/auth-config' && request.method === 'GET') {
    const supabaseUrl = env.SUPABASE_URL || '';
    const supabaseAnonKey = env.SUPABASE_ANON_KEY || '';
    return json(200, { configured: Boolean(supabaseUrl && supabaseAnonKey), supabaseUrl, supabaseAnonKey });
  }
  if (url.pathname === '/api/document-qa') return handleDocumentQA(request, env);
  if (url.pathname === '/api/document-compare') return handleDocumentCompare(request, env);
  if (url.pathname === '/api/verify-translation') return handleVerifyTranslation(request, env);
  if (url.pathname !== '/api/translate') return json(404, { error: 'API route not found.' });
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
  if (!env.GEMINI_API_KEY) return json(503, { error: 'AI service is not configured. Add GEMINI_API_KEY to the Cloudflare Worker secrets.' });
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (isRateLimited(ip)) return json(429, { error: 'Too many requests from this connection. Please wait one minute and try again.' });

  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > 6 * 1024 * 1024) return json(413, { error: 'Request is too large. Image uploads are limited to 4 MB.' });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: 'Invalid request body.' }); }
  let image;
  try { image = parseImageDataUrl(body.imageDataUrl); }
  catch (error) { return json(400, { error: error.message }); }

  const action = body.action === 'improve' ? 'improve' : 'translate';
  const cleanText = String(body.text || '').trim();
  const style = String(body.style || 'business');
  if (!cleanText && !image) return json(400, { error: 'Enter text or upload an image.' });
  if (cleanText.length > MAX_TEXT_CHARS) return json(413, { error: `Text is too long. Maximum length is ${MAX_TEXT_CHARS.toLocaleString('en-US')} characters.` });
  if (image && action === 'improve') return json(400, { error: 'Please translate the image first, then improve the generated versions.' });

  const targetLanguage = ['english', 'polish', 'russian', 'french', 'italian'].includes(body.targetLanguage) ? body.targetLanguage : 'polish';
  const targetNames = { english: 'English', polish: 'Polish', russian: 'Russian', french: 'French', italian: 'Italian' };
  const targetName = targetNames[targetLanguage];
  const currentTranslation = String(body.currentTranslation || '').slice(0, MAX_TEXT_CHARS);
  if (action === 'improve' && !currentTranslation.trim()) {
    return json(400, { error: 'Translate the text first, then use Improve.' });
  }

  const styleGuide = STYLE_GUIDES[style] || STYLE_GUIDES.business;
  const task = action === 'improve'
    ? `Improve the existing ${targetName} translation below. Correct grammar, clarity, naturalness and flow while preserving its meaning, facts, names, figures, dates, conditions and level of certainty. Do not add information.\n\nSOURCE TEXT:\n${cleanText}\n\nCURRENT ${targetName.toUpperCase()} TRANSLATION:\n${currentTranslation}`
    : `${image
      ? `Read all visible text in the attached image in its original reading order. Transcribe it accurately into extractedText, preserving paragraphs, line breaks and lists. Translate that extracted text into ${targetName}. ${cleanText ? `Additional context from the user:\n${cleanText}` : ''}`
      : `Translate and professionally edit the following text into ${targetName}. Detect the source language automatically. If the source is already ${targetName}, correct and improve it in the same language rather than translating it elsewhere.\n\nSOURCE TEXT:\n${cleanText}`}

Preserve paragraph breaks, blank lines, headings, numbering, bullet lists and meaningful line breaks. Use natural, concise language. Do not invent facts, admissions, legal references, threats, deadlines, promises or obligations.`;

  const prompt = `You are LINGO AI, a multilingual business communication editor.\n\nTARGET LANGUAGE: ${targetName}\nSELECTED STYLE: ${styleGuide}\n\nReturn only valid JSON with exactly these string keys: extractedText, detectedLanguage, translation. For text input, extractedText must equal the original source text. For image input, extractedText must be an accurate transcription. detectedLanguage must be the source language name in English, or Unknown if uncertain. The translation must be entirely in ${targetName}, preserve the source meaning and formatting, and be ready to send. No markdown fences or explanations.\n\nTASK:\n${task}`;

  const parts = [{ text: prompt }];
  if (image) parts.push({ inline_data: { mime_type: image.mimeType, data: image.data } });
  try {
    const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    const geminiStartedAt = Date.now();
    const upstream = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: 0.25, responseMimeType: 'application/json', maxOutputTokens: 5000 }
      })
    });
    const geminiMs = Date.now() - geminiStartedAt;
    const payload = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      if (upstream.status === 429) return json(429, { error: 'The Gemini request limit has been reached. Please try again later.' });
      if ([400, 403, 404].includes(upstream.status)) return json(upstream.status, { error: 'Gemini rejected the request. Check the API key, model access and quota in Google AI Studio.' });
      return json(502, { error: (payload?.error?.message || 'The AI provider returned an error.').slice(0, 260) });
    }
    const raw = payload?.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('') || '';
    const parsed = extractJson(raw);
    const result = {
      extractedText: String(parsed.extractedText || cleanText).trim(),
      detectedLanguage: String(parsed.detectedLanguage || 'Unknown').slice(0, 80),
      translation: String(parsed.translation || '').trim()
    };
    if (!result.translation) throw new Error(`The AI did not return a ${targetName} translation. Please try again.`);
    if (image && !result.extractedText) throw new Error('No readable text was detected in the image. Try a clearer image.');
    return json(200, result, {
      'Server-Timing': `gemini;dur=${geminiMs}`,
      'X-Lingo-Gemini-Ms': String(geminiMs)
    });
  } catch (error) {
    return json(502, { error: error.message || 'Could not connect to the AI service. Please try again.' });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, env);
    return env.ASSETS.fetch(request);
  }
};
