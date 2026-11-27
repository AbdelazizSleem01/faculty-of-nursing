const DEFAULT_MODELS = [
  'gemini-flash-latest',
  'gemini-3.8-flash',
  'gemini-3.1-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-2.5-flash-lite'
];

function getModelList() {
  const customList = (process.env.GEMINI_MODELS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const single = process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL.trim()] : [];
  return [...new Set([...single, ...customList, ...DEFAULT_MODELS])];
}

async function callModel(model, apiKey, payload, timeoutMs = 8000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ac.signal
      }
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return { ok: false, status: response.status, error: data?.error?.message || 'Upstream error' };
    }
    const text = (data?.candidates?.[0]?.content?.parts || [])
      .map(p => p.text || '')
      .join('')
      .trim();
    if (!text) {
      return { ok: false, status: 502, error: 'Empty response from model' };
    }
    return { ok: true, text };
  } catch (err) {
    return { ok: false, status: 504, error: err?.name === 'AbortError' ? 'Timeout' : 'Network error' };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY is not configured' });
  }

  const { system, messages } = req.body || {};
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'messages array is required' });
  }

  const contents = messages.map(m => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: String(m.content || '') }]
  }));

  const payload = {
    contents,
    generationConfig: {
      temperature: 0.4,
      maxOutputTokens: 450
    }
  };

  if (system) {
    payload.systemInstruction = {
      parts: [{ text: String(system) }]
    };
  }

  const models = getModelList();
  let lastResult = { status: 502, error: 'All models failed' };

  for (const model of models) {
    const result = await callModel(model, apiKey, payload);
    if (result.ok) {
      return res.status(200).json({ text: result.text, model });
    }
    lastResult = result;
    // Stop immediately on auth/bad-request errors; otherwise fall back to next model
    if (result.status === 400 || result.status === 401 || result.status === 403) {
      break;
    }
  }

  return res.status(lastResult.status === 429 ? 429 : 502).json({
    error: lastResult.error
  });
};
