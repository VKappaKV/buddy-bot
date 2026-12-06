export function cancelBody(
  target: ReadableStream<Uint8Array> | ReadableStreamDefaultReader<Uint8Array> | null,
) {
  try {
    void target?.cancel().catch(() => undefined);
  } catch {
    // Providers must not delay a decision by stalling cancellation.
  }
}

async function consumeBody(
  stream: ReadableStream<Uint8Array> | null,
  limit: number,
  consume: (chunk: Uint8Array) => void,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!stream) return false;
  const reader = stream.getReader();
  let onAbort: (() => void) | undefined;
  const read = async () => {
    let size = 0;
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) return true;
      size += value.byteLength;
      if (size > limit) {
        cancelBody(reader);
        return false;
      }
      consume(value);
    }
  };
  try {
    if (!signal) return await read();
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
    return await Promise.race([read(), aborted]);
  } catch (error) {
    cancelBody(reader);
    throw error;
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      /* the pending read can still own the lock */
    }
  }
}

/** Read a bounded body. Missing or oversized bodies return null, transport failures propagate. */
export async function readProviderBody(
  stream: ReadableStream<Uint8Array> | null,
  limit: number,
  signal?: AbortSignal,
) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const complete = await consumeBody(
    stream,
    limit,
    (chunk) => {
      if (chunk.byteLength === 0) return;
      chunks.push(new Uint8Array(chunk));
      size += chunk.byteLength;
    },
    signal,
  );
  if (!complete) return null;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function readUtf8Body(stream: ReadableStream<Uint8Array> | null, limit: number) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
  let text = '';
  const complete = await consumeBody(stream, limit, (chunk) => {
    text += decoder.decode(chunk, { stream: true });
  });
  return complete ? text + decoder.decode() : null;
}

/** Apply one deadline to fetch and the subsequent response read. */
export async function withinProviderDeadline<T>(
  ms: number,
  perform: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(undefined);
    }, ms);
  });
  try {
    return await Promise.race([perform(controller.signal), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
