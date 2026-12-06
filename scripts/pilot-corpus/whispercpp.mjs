import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const MAX_OUTPUT_BYTES = 64 * 1024;
const TIMEOUT_MS = 90_000;

async function ordinaryFile(file, label) {
  try {
    const absolute = await realpath(resolve(file));
    const details = await stat(absolute);
    if (!details.isFile()) throw new Error();
    return absolute;
  } catch {
    throw new Error(`Il file ${label} selezionato non è disponibile.`);
  }
}

function runWhisper(executable, modelFile, inputFile, outputBase) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let timedOut = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) rejectPromise(error);
      else resolvePromise();
    };

    let child;
    let timer;
    try {
      child = spawn(
        executable,
        ['-l', 'it', '-ng', '-nt', '-otxt', '-of', outputBase, '-m', modelFile, '-f', inputFile],
        { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] },
      );
    } catch {
      finish(new Error('Whisper.cpp non è stato avviato.'));
      return;
    }

    timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill(process.platform === 'win32' ? undefined : 'SIGKILL');
      } catch {
        // Wait for close even if termination reports an error.
      }
    }, TIMEOUT_MS);
    child.once('error', () => {
      if (!timedOut) finish(new Error('Whisper.cpp non è stato avviato.'));
    });
    child.once('close', (code) => {
      if (timedOut) {
        finish(new Error('Whisper.cpp ha superato il limite di 90 secondi.'));
        return;
      }
      if (code !== 0) finish(new Error('Whisper.cpp non ha completato la trascrizione.'));
      else finish();
    });
  });
}

async function readBoundedOutput(file) {
  let handle;
  try {
    handle = await open(file, 'r');
    const chunks = [];
    let total = 0;
    while (total <= MAX_OUTPUT_BYTES) {
      const buffer = Buffer.alloc(Math.min(8192, MAX_OUTPUT_BYTES + 1 - total));
      const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, null);
      if (bytesRead === 0) break;
      chunks.push(buffer.subarray(0, bytesRead));
      total += bytesRead;
    }
    if (total > MAX_OUTPUT_BYTES) throw new Error('oversize');
    return Buffer.concat(chunks, total).toString('utf8');
  } finally {
    await handle?.close();
  }
}

export async function createWhisperCppSubmit({ executable, modelFile }) {
  const executablePath = await ordinaryFile(executable, 'eseguibile');
  const modelPath = await ordinaryFile(modelFile, 'modello');
  const modelSha256 = await new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash('sha256');
    const stream = createReadStream(modelPath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', () => rejectPromise(new Error('Impossibile leggere il modello selezionato.')));
    stream.once('end', () => resolvePromise(hash.digest('hex')));
  });

  async function submit(bytes) {
    if (!(bytes instanceof Uint8Array)) throw new Error('L’audio fornito non è valido.');
    let directory;
    try {
      directory = await mkdtemp(join(tmpdir(), 'buddy-whispercpp-'));
      const inputFile = join(directory, 'input.wav');
      const outputBase = join(directory, 'transcript');
      await writeFile(inputFile, bytes, { mode: 0o600, flag: 'wx' });
      await runWhisper(executablePath, modelPath, inputFile, outputBase);
      let output;
      try {
        output = await readBoundedOutput(`${outputBase}.txt`);
      } catch (error) {
        if (error?.message === 'oversize') throw new Error('La trascrizione supera il limite consentito.');
        throw new Error('Whisper.cpp non ha prodotto il file di trascrizione.');
      }
      return output;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Whisper.cpp')) throw error;
      if (error instanceof Error && error.message === 'La trascrizione supera il limite consentito.')
        throw error;
      throw new Error('La trascrizione locale non è riuscita.');
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { submit, modelSha256 };
}
