const MODEL = 'gemini-2.5-flash-lite';
const STYLE_GUIDES = {
  hard: 'HARD / DIRECT: Be firm, blunt, assertive and direct. Remove unnecessary politeness and weak wording. Make the message sound serious and decisive, but do not add insults, threats, profanity, legal claims, deadlines, facts, or commitments that the source does not contain.',
  friendly: 'FRIENDLY / NATURAL: Sound warm, relaxed, natural and human, like a message to a good colleague or acquaintance. Avoid stiff corporate language and excessive formality. Stay confident and clear.',
  business: 'BUSINESS / PROFESSIONAL: Use clear, calm, confident, natural professional language suitable for clients, carriers, colleagues and business partners. Be concise. Avoid inflated vocabulary and bureaucratic wording.',
  formal: 'FORMAL / LEGAL: Use precise, formal, well-structured and legally careful language suitable for official correspondence, claims, contracts and disputes. Do not invent laws, legal grounds, contractual clauses, facts, admissions, deadlines or obligations. Preserve the exact meaning and degree of certainty in the source.'
};

function json(statusCode, body) {
  return { statusCode, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) };
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' };
  if (event.httpMethod !== 'POST') return json(405, { error: 'Метод не поддерживается.' });
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return json(503, { error: 'Не подключён бесплатный Gemini API. Добавь GEMINI_API_KEY в Netlify → Site configuration → Environment variables.' });
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Некорректный запрос.' }); }
  const { action = 'translate', text = '', english = '', polish = '', style = 'business' } = body;
  const cleanText = String(text).trim();
  if (!cleanText) return json(400, { error: 'Добавь текст для перевода.' });
  if (cleanText.length > 12000) return json(413, { error: 'Слишком длинный текст. Максимум — 12 000 символов.' });
  const guide = STYLE_GUIDES[style] || STYLE_GUIDES.business;
  const task = action === 'improve'
    ? `Improve the two existing translations below. Keep their meaning aligned with the original source, preserve all factual details, names, amounts, dates and commitments. Do not add information. Return a polished English and Polish version.\nORIGINAL SOURCE:\n${cleanText}\n\nCURRENT ENGLISH:\n${String(english).slice(0, 12000)}\n\nCURRENT POLISH:\n${String(polish).slice(0, 12000)}`
    : `Detect the source language automatically. Translate and intelligently rewrite the message into BOTH English and Polish. The output must sound natural to a native speaker, grammatically correct, concise and clear. Do not translate word-for-word if a natural equivalent is better. Preserve the original meaning, facts, names, dates, numbers, amounts, conditions, uncertainty and level of commitment. Do not add explanations or information.\nSOURCE TEXT:\n${cleanText}`;
  const prompt = `You are a high-quality multilingual translator and communication editor.\n\nSTYLE TO APPLY TO BOTH LANGUAGES:\n${guide}\n\nGLOBAL RULES:\n- Confidence and clarity must be present in every style.\n- Use common, natural vocabulary. Avoid pompous, overly complex or artificial phrasing.\n- Never change the user's position or make them sound more apologetic or more aggressive than the selected style requires.\n- Preserve the exact meaning. Never invent facts, legal references, threats, promises or obligations.\n- Return valid JSON only, with exactly these string keys: detectedLanguage, english, polish. No markdown fences, no commentary.\n\nTASK:\n${task}`;
  try {
    const upstream = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.35, responseMimeType: 'application/json', maxOutputTokens: 1800 } })
    });
    const payload = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      const message = payload?.error?.message || 'Ошибка AI-провайдера.';
      if (upstream.status === 429) return json(429, { error: 'Бесплатный лимит Gemini временно исчерпан. Попробуй позже.' });
      if (upstream.status === 400 || upstream.status === 403) return json(upstream.status, { error: 'Gemini отклонил запрос. Проверь API-ключ и доступность бесплатной модели.' });
      return json(502, { error: message.slice(0, 240) });
    }
    const raw = payload?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
    const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    const parsed = JSON.parse(cleaned);
    if (!parsed.english || !parsed.polish) throw new Error('AI вернул неполный результат. Попробуй ещё раз.');
    return json(200, { detectedLanguage: String(parsed.detectedLanguage || 'не определён'), english: String(parsed.english), polish: String(parsed.polish) });
  } catch (error) {
    return json(502, { error: error.message || 'Не удалось связаться с AI. Попробуй ещё раз.' });
  }
};
