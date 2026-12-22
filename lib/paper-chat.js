'use strict';

const { findChatProvider } = require('./providers');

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

function joinUrl(base, suffix) {
  return String(base || '').replace(/\/$/, '') + suffix;
}

function chatCompletionsUrl(url) {
  const raw = String(url || 'https://api.openai.com/v1/chat/completions').replace(/\/$/, '');
  return /\/chat\/completions$/i.test(raw) ? raw : raw + '/chat/completions';
}

function anthropicMessagesUrl(url) {
  const raw = String(url || 'https://api.anthropic.com/v1').replace(/\/$/, '');
  if (/\/messages$/i.test(raw)) return raw;
  if (/\/v1$/i.test(raw)) return raw + '/messages';
  return raw + '/v1/messages';
}

async function askOpenAiCompatible(options) {
  const opts = options || {};
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const endpoint = chatCompletionsUrl(opts.url);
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

function mergeAnthropicMessages(messages) {
  const merged = [];
  (messages || []).forEach((item) => {
    if (!item || !item.content) return;
    const role = item.role === 'assistant' ? 'assistant' : 'user';
    const last = merged[merged.length - 1];
    if (last && last.role === role) {
      last.content += '\n\n' + String(item.content);
      return;
    }
    merged.push({ role: role, content: String(item.content) });
  });
  if (merged.length && merged[0].role !== 'user') {
    merged.unshift({ role: 'user', content: 'Continue from the paper.' });
  }
  return merged;
}

async function askAnthropic(options) {
  const opts = options || {};
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const messages = Array.isArray(opts.messages) ? opts.messages : [];
  const system = messages
    .filter((item) => item && item.role === 'system' && item.content)
    .map((item) => String(item.content))
    .join('\n\n');
  const headers = {
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01',
  };
  if (opts.apiKey) headers['x-api-key'] = String(opts.apiKey).trim();
  const response = await fetchImpl(anthropicMessagesUrl(opts.url), {
    method: 'POST',
    headers: headers,
    body: JSON.stringify({
      model: opts.model || 'claude-3-5-haiku-latest',
      max_tokens: 1024,
      system: system,
      messages: mergeAnthropicMessages(messages.filter((item) => item && item.role !== 'system')),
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
  const blocks = payload && Array.isArray(payload.content) ? payload.content : [];
  const text = blocks
    .filter((block) => block && block.type === 'text' && block.text)
    .map((block) => block.text)
    .join('\n')
    .trim();
  if (!text) {
    throw makeError('The chat provider returned an empty reply.', 'CHAT_EMPTY');
  }
  return text;
}

async function askOllama(options) {
  const opts = options || {};
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const base = String(opts.url || 'http://127.0.0.1:11434').replace(/\/$/, '');
  const response = await fetchImpl(joinUrl(base, '/api/chat'), {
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

  const spec = findChatProvider(opts.provider);
  const apiKey = String(opts.apiKey || opts.openaiKey || opts.customKey || '').trim();
  const endpoint = String(opts.endpoint || opts.customUrl || opts.ollamaUrl || spec.defaultEndpoint || '').trim();
  const model = String(opts.model || opts.ollamaModel || spec.defaultModel || '').trim();

  if (spec.kind === 'ollama') {
    return askOllama({
      url: endpoint || spec.defaultEndpoint,
      model: model || spec.defaultModel,
      messages: messages,
      fetchImpl: opts.fetchImpl,
    });
  }
  if (spec.endpointRequired && !endpoint) {
    throw makeError('Add a chat endpoint in Settings.', 'CHAT_URL_MISSING');
  }
  if (spec.keyRequired && !apiKey) {
    throw makeError('Add a chat API key in Settings.', 'CHAT_KEY_MISSING');
  }
  if (spec.kind === 'anthropic') {
    return askAnthropic({
      url: endpoint,
      apiKey: apiKey,
      model: model || spec.defaultModel,
      messages: messages,
      fetchImpl: opts.fetchImpl,
    });
  }
  return askOpenAiCompatible({
    url: endpoint,
    apiKey: apiKey,
    model: model || spec.defaultModel,
    messages: messages,
    fetchImpl: opts.fetchImpl,
  });
}

module.exports = {
  clipPaper,
  askPaper,
};
