'use strict';

function makeError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function clipPaper(text) {
  const source = String(text || '').replace(/\s+/g, ' ').trim();
  if (source.length <= 24000) return source;
  return source.slice(0, 24000) + '…';
}

async function readError(response) {
  const status = response && response.status ? response.status : 0;
  let detail = '';
  try {
    detail = String(await response.text()).slice(0, 240);
  } catch (_error) {
    detail = '';
  }
  return { status, detail };
}

async function askOpenAiCompatible(options) {
  const opts = options || {};
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const url = String(opts.url || 'https://api.openai.com/v1/chat/completions').replace(/\/$/, '');
  const endpoint = /\/chat\/completions$/i.test(url) ? url : url + '/chat/completions';
  const headers = { 'Content-Type': 'application/json' };
  if (opts.apiKey) headers.Authorization = 'Bearer ' + String(opts.apiKey).trim();
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: headers,
    body: JSON.stringify({
      model: opts.model || 'gpt-4o-mini',
      messages: opts.messages,
    }),
  });
  if (!response || !response.ok) {
    const info = await readError(response);
    throw makeError(
      'Chat request failed (' + info.status + ')' + (info.detail ? ': ' + info.detail : ''),
      'CHAT_REQUEST_FAILED'
    );
  }
  const payload = await response.json();
  const text =
    payload &&
    payload.choices &&
    payload.choices[0] &&
    payload.choices[0].message &&
    payload.choices[0].message.content;
  if (!text) {
    throw makeError('The chat provider returned an empty reply.', 'CHAT_EMPTY');
  }
  return String(text);
}

async function askOllama(options) {
  const opts = options || {};
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const base = String(opts.url || 'http://127.0.0.1:11434').replace(/\/$/, '');
  const response = await fetchImpl(base + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: opts.model || 'llama3.2',
      stream: false,
      messages: opts.messages,
    }),
  });
  if (!response || !response.ok) {
    const info = await readError(response);
    throw makeError(
      'Local model request failed (' + info.status + ')' + (info.detail ? ': ' + info.detail : ''),
      'CHAT_LOCAL_FAILED'
    );
  }
  const payload = await response.json();
  const text = payload && payload.message && payload.message.content;
  if (!text) {
    throw makeError('The local model returned an empty reply.', 'CHAT_EMPTY');
  }
  return String(text);
}

async function askPaper(options) {
  const opts = options || {};
  const question = String(opts.question || '').trim();
  if (!question) {
    throw makeError('Enter a question about the paper.', 'CHAT_QUESTION_REQUIRED');
  }
  const paper = clipPaper(opts.paperText);
  if (!paper) {
    throw makeError('Open a paper before asking a question.', 'CHAT_PAPER_REQUIRED');
  }
  const history = Array.isArray(opts.history) ? opts.history.slice(-8) : [];
  const messages = [
    {
      role: 'system',
      content:
        'You help a researcher read one academic paper. Answer only from the paper text. If the paper does not say, say so. Keep answers short.',
    },
    { role: 'user', content: 'Paper text:\n' + paper },
  ].concat(
    history
      .filter((item) => item && item.role && item.content)
      .map((item) => ({ role: item.role === 'assistant' ? 'assistant' : 'user', content: String(item.content) }))
  );
  messages.push({ role: 'user', content: question });

  const provider = String(opts.provider || 'openai');
  if (provider === 'ollama') {
    return askOllama({
      url: opts.ollamaUrl,
      model: opts.ollamaModel,
      messages: messages,
      fetchImpl: opts.fetchImpl,
    });
  }
  if (provider === 'custom') {
    if (!opts.customUrl) {
      throw makeError('Enter a chat API URL.', 'CHAT_URL_MISSING');
    }
    return askOpenAiCompatible({
      url: opts.customUrl,
      apiKey: opts.customKey,
      model: opts.model,
      messages: messages,
      fetchImpl: opts.fetchImpl,
    });
  }
  if (!opts.openaiKey) {
    throw makeError('Enter an API key for paper chat, or switch to a local model.', 'CHAT_KEY_MISSING');
  }
  return askOpenAiCompatible({
    apiKey: opts.openaiKey,
    model: opts.model,
    messages: messages,
    fetchImpl: opts.fetchImpl,
  });
}

module.exports = {
  clipPaper,
  askPaper,
};
