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

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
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

  const english = String(body.english || '').slice(0, MAX_TEXT_CHARS);
  const polish = String(body.polish || '').slice(0, MAX_TEXT_CHARS);
  const russian = String(body.russian || '').slice(0, MAX_TEXT_CHARS);
  if (action === 'improve' && ![english, polish, russian].some(value => value.trim())) {
    return json(400, { error: 'Generate the three language versions first, then use Improve.' });
  }

  const task = action === 'improve'
    ? `Refine the three current language versions below. Improve clarity, grammar, flow, naturalness and effectiveness in the selected style. Keep all three aligned with the user's original meaning and intent. If a version is already in its target language, edit it in that same language rather than translating it into another language. Preserve all facts, names, figures, dates, terms, conditions, uncertainty and commitments. Do not add unsupported information.\n\nUSER'S ORIGINAL TEXT:\n${cleanText}\n\nCURRENT ENGLISH VERSION:\n${english}\n\nCURRENT POLISH VERSION:\n${polish}\n\nCURRENT RUSSIAN VERSION:\n${russian}`
    : `Detect the source language automatically. The source may be ANY language, including Russian, Ukrainian, Polish, English, German, French, Italian, Spanish, Arabic and others.\n\n${image ? `IMAGE INPUT: Read all visible text in the attached image. Transcribe it accurately into extractedText. Preserve paragraph breaks, line breaks, lists and the original reading order. Then translate and improve the extracted content into all three target languages.\n${cleanText ? `USER'S ADDITIONAL INSTRUCTIONS / CONTEXT:\n${cleanText}` : ''}` : `TEXT INPUT:\n${cleanText}`}\n\nProduce three ready-to-send versions: ENGLISH, POLISH and RUSSIAN. This is meaning-based translation and communication editing, not word-for-word translation.\n\nSAME-LANGUAGE EDITING IS REQUIRED:\n- If the input is English, rewrite and improve the English version in English; also create Polish and Russian versions.\n- If the input is Polish, rewrite and improve the Polish version in Polish; also create English and Russian versions.\n- If the input is Russian, rewrite and improve the Russian version in Russian; also create English and Polish versions. The Russian output is mandatory and must contain natural, grammatically correct Russian. Never leave it empty, in another language, or merely copy unrelated source text.\n- If the input is another language, create natural English, Polish and Russian versions.\n\nPARAGRAPH AND FORMATTING PRESERVATION IS CRITICAL:\n- Preserve every paragraph break from the source. A blank line between paragraphs must remain a blank line in all three outputs.\n- Preserve meaningful line breaks, bullet lists, numbering, headings and the order of content.\n- Never merge separate paragraphs into one block. Do not add line breaks inside a paragraph unless needed for a list.\n\nIf the input is a brief about what the user wants to tell someone, turn it into a complete, natural message addressed to the intended recipient. Do not reproduce meta-instructions to the AI as if they were part of the message.\n\nIf the user wants to make clear that the recipient caused a delay, mistake or problem, state responsibility firmly when the user's notes provide facts that support it. Never invent blame, facts, evidence, legal grounds, deadlines, threats, promises or obligations. Preserve names, dates, numbers, amounts, conditions, uncertainty and the user's actual position.`;

  const prompt = `You are LINGO AI, a multilingual communication editor and translator.\n\nSELECTED STYLE FOR ALL THREE LANGUAGES:\n${STYLE_GUIDES[style] || STYLE_GUIDES.business}\n\nRULES:\n- Return all three target languages every time: English, Polish and Russian. Never omit one.\n- The Russian version is a first-class required output, not optional. For Russian input, correct and improve the Russian text in Russian.\n- Confidence and clarity must be present in every style.\n- Use ordinary, natural vocabulary. Avoid pompous, complicated, artificial or bureaucratic wording.\n- Keep the message concise unless the source clearly needs more detail.\n- Preserve the user's meaning, intention, facts and level of certainty.\n- Preserve paragraph breaks, blank lines, lists and meaningful line breaks in every output.\n- Do not invent facts, admissions, legal references, contractual clauses, threats, deadlines, promises or obligations.\n- Do not insert profanity or personal insults, even in ASSERTIVE / DIRECT style.\n- Output only valid JSON with exactly these string keys: extractedText, detectedLanguage, english, polish, russian. For text-only input, extractedText must equal the original input. For image input, extractedText must be an accurate transcription preserving paragraph structure. detectedLanguage should be the source language name in English; if uncertain, use Unknown. No markdown fences, explanations or extra keys.\n\nTASK:\n${task}`;

  const parts = [{ text: prompt }];
  if (image) parts.push({ inline_data: { mime_type: image.mimeType, data: image.data } });
  try {
    const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    const upstream = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: 0.25, responseMimeType: 'application/json', maxOutputTokens: 7000 }
      })
    });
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
      english: String(parsed.english || '').trim(),
      polish: String(parsed.polish || '').trim(),
      russian: String(parsed.russian || '').trim()
    };
    if (!result.english || !result.polish || !result.russian) throw new Error('The AI did not return all three language versions. Please try again.');
    if (image && !result.extractedText) throw new Error('No readable text was detected in the image. Try a clearer image.');
    return json(200, result);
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
