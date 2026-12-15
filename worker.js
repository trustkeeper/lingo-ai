const MAX_TEXT_CHARS = 12000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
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

function extractJson(value) {
  const cleaned = String(value || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try { return JSON.parse(cleaned); } catch {}
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
  throw new Error('The AI returned an unreadable response. Please try again.');
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  if (url.pathname === '/api/auth-config' && request.method === 'GET') {
    const supabaseUrl = env.SUPABASE_URL || '';
    const supabaseAnonKey = env.SUPABASE_ANON_KEY || '';
    return json(200, { configured: Boolean(supabaseUrl && supabaseAnonKey), supabaseUrl, supabaseAnonKey });
  }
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

  const targetLanguage = ['english', 'polish', 'russian'].includes(body.targetLanguage) ? body.targetLanguage : 'polish';
  const targetNames = { english: 'English', polish: 'Polish', russian: 'Russian' };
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
