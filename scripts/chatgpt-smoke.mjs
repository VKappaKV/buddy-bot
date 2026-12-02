const endpoint = 'https://api.openai.com/v1/responses';
const defaultModel = 'gpt-6.2-sol';
const input = 'Reply with exactly: Buddy local text smoke succeeded.';
const maxStreamBytes = 4 * 1024 * 1024;

function fail(message) {
  console.error(`ChatGPT text smoke failed: ${message}`);
  process.exitCode = 1;
}

function parseEvent(block) {
  let eventName = '';
  const data = [];
  for (const line of block.split(/\r\n|\n|\r/)) {
    if (!line || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') eventName = value;
    else if (field === 'data') data.push(value);
  }
  if (data.length === 0) return null;

  let payload;
  try {
    payload = JSON.parse(data.join('\n'));
  } catch {
    throw new Error('The server returned an invalid event stream.');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('The server returned an invalid event stream.');
  }
  return { type: typeof payload.type === 'string' ? payload.type : eventName, payload };
}

async function main() {
  const token = process.env.BUDDY_CHATGPT_ACCESS_TOKEN;
  if (!token?.trim()) {
    fail('set BUDDY_CHATGPT_ACCESS_TOKEN to a user-authorized SIWC access token. No request was sent.');
    return;
  }

  const model = process.env.BUDDY_CHATGPT_MODEL?.trim() || defaultModel;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(model)) {
    fail(
      'BUDDY_CHATGPT_MODEL must be a model ID containing only letters, numbers, dots, underscores, or hyphens.',
    );
    return;
  }
  const showResponse = process.env.BUDDY_CHATGPT_SHOW_RESPONSE === 'true';

  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      body: JSON.stringify({
        model,
        input: [{ role: 'user', content: input }],
        store: false,
        stream: true,
      }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    fail(
      error?.name === 'TimeoutError'
        ? 'request timed out after 120 seconds.'
        : 'request could not be completed. Check network connectivity.',
    );
    return;
  }

  if (!response.ok) {
    fail(
      `Responses API returned HTTP ${response.status}. Check the token consent, model access, and ChatGPT plan availability.`,
    );
    return;
  }
  if (!response.body) {
    fail('Responses API returned no event stream.');
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let receivedBytes = 0;
  let completed = false;
  let terminalError = '';
  let privateText = '';

  const handleBlock = (block) => {
    const event = parseEvent(block);
    if (!event) return;
    if (event.type === 'response.output_text.delta' && showResponse) {
      const delta = event.payload.delta;
      if (typeof delta === 'string') privateText += delta;
    } else if (event.type === 'response.completed') {
      completed = true;
    } else if (
      event.type === 'response.failed' ||
      event.type === 'response.incomplete' ||
      event.type === 'error'
    ) {
      terminalError = event.type;
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      receivedBytes += value.byteLength;
      if (receivedBytes > maxStreamBytes)
        throw new Error('The response stream exceeded the 4 MiB safety limit.');
      buffer += decoder.decode(value, { stream: true });

      let boundary;
      while ((boundary = /\r\n\r\n|\n\n|\r\r/.exec(buffer))) {
        const block = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        handleBlock(block);
        if (terminalError) break;
      }
      if (terminalError) break;
    }
    if (terminalError) {
      await reader.cancel().catch(() => {});
      buffer = '';
    } else {
      buffer += decoder.decode();
      if (buffer.trim()) handleBlock(buffer);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    fail(
      error instanceof Error && error.message.includes('4 MiB')
        ? 'response stream exceeded the 4 MiB safety limit.'
        : 'response stream could not be read or parsed.',
    );
    return;
  } finally {
    reader.releaseLock();
  }

  if (terminalError) {
    fail(`Responses stream ended with ${terminalError}. No response content was printed.`);
    return;
  }
  if (!completed) {
    fail('stream ended before response.completed. No response content was printed.');
    return;
  }

  console.log(`ChatGPT text smoke succeeded (model=${model}; response.completed received).`);
  if (showResponse) console.log(`Response: ${privateText}`);
}

main().catch(() => fail('unexpected local error. No token or response content was printed.'));
