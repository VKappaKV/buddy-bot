import { lstat, open } from 'node:fs/promises';
import path from 'node:path';

const MAX_SAMPLE_BYTES = 1024 * 1024;
const CASE_IDS = Array.from({ length: 20 }, (_, index) => `IT-A${String(index + 1).padStart(2, '0')}`);

function parseWave(bytes, id) {
  if (
    bytes.length < 12 ||
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new Error(`${id}: expected RIFF/WAVE audio`);
  }
  const riffEnd = bytes.readUInt32LE(4) + 8;
  if (riffEnd !== bytes.length) throw new Error(`${id}: RIFF size does not match file size`);

  let offset = 12;
  let format;
  let data;
  while (offset + 8 <= bytes.length) {
    const name = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + size;
    if (end > bytes.length) throw new Error(`${id}: truncated ${name} chunk`);
    if (name === 'fmt ') {
      if (format) throw new Error(`${id}: duplicate fmt chunk`);
      if (size < 16) throw new Error(`${id}: invalid fmt chunk`);
      format = {
        code: bytes.readUInt16LE(start),
        channels: bytes.readUInt16LE(start + 2),
        sampleRate: bytes.readUInt32LE(start + 4),
        byteRate: bytes.readUInt32LE(start + 8),
        blockAlign: bytes.readUInt16LE(start + 12),
        bits: bytes.readUInt16LE(start + 14),
      };
    } else if (name === 'data') {
      if (data) throw new Error(`${id}: duplicate data chunk`);
      data = { size, start };
    }
    offset = end + (size % 2);
  }
  if (offset !== bytes.length || !format || !data) throw new Error(`${id}: missing or malformed WAV chunks`);
  if (
    format.code !== 1 ||
    format.channels < 1 ||
    format.sampleRate < 1 ||
    (format.bits !== 8 && format.bits !== 16 && format.bits !== 24 && format.bits !== 32)
  ) {
    throw new Error(`${id}: expected PCM WAV format`);
  }
  const expectedAlign = (format.channels * format.bits) / 8;
  if (
    format.blockAlign !== expectedAlign ||
    format.byteRate !== format.sampleRate * expectedAlign ||
    data.size === 0 ||
    data.size % expectedAlign !== 0
  ) {
    throw new Error(`${id}: inconsistent PCM/data size`);
  }
  return data.size / format.byteRate;
}

export async function loadPilotAudio(audioCases, directory) {
  if (!Array.isArray(audioCases) || audioCases.length !== CASE_IDS.length)
    throw new Error('Expected exactly 20 audio cases');
  const ids = new Set(audioCases.map((item) => item?.id));
  if (ids.size !== CASE_IDS.length || CASE_IDS.some((id) => !ids.has(id)))
    throw new Error('Audio case IDs must be exactly IT-A01 through IT-A20');

  const result = new Map();
  for (const id of CASE_IDS) {
    const entry = audioCases.find((item) => item.id === id);
    if (typeof entry.reference_transcript !== 'string' || entry.reference_transcript.trim() === '')
      throw new Error(`${id}: missing reference transcript`);
    const filename = path.join(directory, `${id}.wav`);
    const entryStat = await lstat(filename);
    if (!entryStat.isFile() || entryStat.isSymbolicLink())
      throw new Error(`${id}: audio must be a regular file`);
    const handle = await open(filename, 'r');
    let bytes;
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new Error(`${id}: audio must be a regular file`);
      if (stat.size > MAX_SAMPLE_BYTES) throw new Error(`${id}: audio exceeds 1 MiB`);
      const expectedSize = stat.size;
      const buffer = Buffer.alloc(expectedSize + 1);
      let total = 0;
      while (total < expectedSize + 1) {
        const { bytesRead } = await handle.read(buffer, total, expectedSize + 1 - total, total);
        if (bytesRead === 0) break;
        total += bytesRead;
      }
      const afterStat = await handle.stat();
      if (total !== expectedSize || afterStat.size !== expectedSize)
        throw new Error(`${id}: audio size changed or file was truncated`);
      bytes = buffer.subarray(0, total);
    } finally {
      await handle.close();
    }
    const durationSeconds = parseWave(bytes, id);
    result.set(id, { bytes: new Uint8Array(bytes), durationSeconds });
  }
  return result;
}

function words(value) {
  return (
    value
      .normalize('NFC')
      .toLocaleLowerCase('it-IT')
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  );
}

export function wordErrors(reference, actual) {
  const left = words(reference);
  const right = words(actual);
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return { errors: previous[right.length], referenceWords: left.length };
}
