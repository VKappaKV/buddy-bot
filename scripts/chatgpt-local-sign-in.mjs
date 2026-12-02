import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import {
  assertCorpusReportDestination,
  prepareAudioEntryCorpus,
  readComparisonReport,
  runAudioEntryCorpus,
  runTextCorpus,
  writeCorpusReport,
} from './pilot-corpus.mjs';

const expectedCommit = '0a36fefeb913055c8c7a1a29b63d82b96b2e841a';
const sdkRoot = join(tmpdir(), 'buddy-siwc-devkit-0a36fef');
const sdkEntry = join(sdkRoot, 'packages', 'local', 'dist', 'index.js');
const harmlessPrompt = 'Reply with exactly: Buddy local sign-in smoke succeeded.';
const syntheticCheckValue = 'buddy-dpapi-check:' + randomUUID();
const entropy = 'BuddyBot.SignInWithChatGPT.v1';
const powershellPath = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);

const encodeCommand = (command) => Buffer.from(command, 'utf16le').toString('base64');
const protectCommand = encodeCommand(
  '$ProgressPreference = "SilentlyContinue"; ' +
    '$ErrorActionPreference = "Stop"; ' +
    '[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
    'try { Add-Type -AssemblyName System.Security -ErrorAction Stop; ' +
    '$plain = [Console]::In.ReadToEnd(); $plainBytes = [Text.Encoding]::UTF8.GetBytes($plain); ' +
    '$entropyBytes = [Text.Encoding]::UTF8.GetBytes("' +
    entropy +
    '"); ' +
    '$protected = [Security.Cryptography.ProtectedData]::Protect($plainBytes, $entropyBytes, [Security.Cryptography.DataProtectionScope]::CurrentUser); ' +
    '[Console]::Out.Write([Convert]::ToBase64String($protected)) } ' +
    'catch { [Console]::Error.WriteLine("DPAPI encryption failed."); exit 1 } ' +
    'finally { if ($plainBytes) { [Array]::Clear($plainBytes, 0, $plainBytes.Length) }; ' +
    'if ($entropyBytes) { [Array]::Clear($entropyBytes, 0, $entropyBytes.Length) } }',
);
const unprotectCommand = encodeCommand(
  '$ProgressPreference = "SilentlyContinue"; ' +
    '$ErrorActionPreference = "Stop"; ' +
    '[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
    'try { Add-Type -AssemblyName System.Security -ErrorAction Stop; ' +
    '$protected = [Console]::In.ReadToEnd(); $protectedBytes = [Convert]::FromBase64String($protected); ' +
    '$entropyBytes = [Text.Encoding]::UTF8.GetBytes("' +
    entropy +
    '"); ' +
    '$plainBytes = [Security.Cryptography.ProtectedData]::Unprotect($protectedBytes, $entropyBytes, [Security.Cryptography.DataProtectionScope]::CurrentUser); ' +
    '[Console]::Out.Write([Text.Encoding]::UTF8.GetString($plainBytes)) } ' +
    'catch { [Console]::Error.WriteLine("DPAPI decryption failed."); exit 1 } ' +
    'finally { if ($protectedBytes) { [Array]::Clear($protectedBytes, 0, $protectedBytes.Length) }; ' +
    'if ($plainBytes) { [Array]::Clear($plainBytes, 0, $plainBytes.Length) }; ' +
    'if ($entropyBytes) { [Array]::Clear($entropyBytes, 0, $entropyBytes.Length) } }',
);

function runPowerShell(encodedCommand, input) {
  try {
    return execFileSync(
      powershellPath,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCommand],
      { input, encoding: 'utf8', windowsHide: true, maxBuffer: 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] },
    );
  } catch {
    throw new Error('Current-user Windows DPAPI is unavailable.');
  }
}

const credentialEncryption = {
  id: 'windows-current-user-dpapi-v1',
  isAvailable: () => process.platform === 'win32' && existsSync(powershellPath),
  encrypt: (plaintext) => Buffer.from(runPowerShell(protectCommand, plaintext), 'utf8'),
  decrypt: (ciphertext) => runPowerShell(unprotectCommand, Buffer.from(ciphertext).toString('utf8')),
};

function fail(message) {
  console.error(`Buddy local sign-in stopped: ${message}`);
  process.exitCode = 1;
}

function verifySdkPin() {
  if (!existsSync(sdkEntry)) throw new Error('The staged local DevKit build is missing.');
  let actualCommit;
  try {
    actualCommit = execFileSync(
      'git',
      ['-c', `safe.directory=${sdkRoot.replaceAll('\\', '/')}`, '-C', sdkRoot, 'rev-parse', 'HEAD'],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
  } catch {
    throw new Error('The staged local DevKit pin could not be verified.');
  }
  if (actualCommit !== expectedCommit)
    throw new Error('The staged local DevKit is not the expected pinned build.');
}

function verifyDpapi() {
  if (process.platform !== 'win32' || !existsSync(powershellPath)) {
    throw new Error('This sign-in entrypoint requires Windows PowerShell and current-user DPAPI.');
  }
  const protectedValue = credentialEncryption.encrypt(syntheticCheckValue);
  const recoveredValue = credentialEncryption.decrypt(protectedValue);
  if (recoveredValue !== syntheticCheckValue) throw new Error('The DPAPI roundtrip check failed.');
}

async function loadSdk() {
  verifySdkPin();
  const sdk = await import(pathToFileURL(sdkEntry).href);
  if (typeof sdk.createChatGPT !== 'function')
    throw new Error('The staged local DevKit has no createChatGPT export.');
  return sdk;
}

async function confirmStart() {
  console.log('This opens OpenAI sign-in for Buddy Bot and requests ChatGPT plan-use consent.');
  console.log('If you grant consent, it will make one short fixed text request.');
  console.log('Credentials will be encrypted for this Windows account in LocalAppData.');
  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    return (await prompt.question('Continue? [y/N] ')).trim().toLowerCase() === 'y';
  } finally {
    prompt.close();
  }
}

async function confirmBenchmark(model, outputPath, prepared) {
  const maximumRequests = prepared?.cases.filter(({ transcript }) => transcript !== '').length ?? 30;
  const input = prepared ? 'transcripts from the two selected reports' : 'synthetic Italian cases';
  console.log(
    `This benchmark will send up to ${maximumRequests} ${input} to OpenAI using the ChatGPT plan-use connection.`,
  );
  if (prepared)
    console.log('Confirm that both selected reports contain only synthetic benchmark transcripts.');
  console.log(`Requested model: ${model}`);
  console.log(`The local report will be written to: ${outputPath}`);
  console.log(
    'Before any case is sent, the signed-in session must be connected with sharing enabled, and this run must be confirmed.',
  );
  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    return (await prompt.question('Type BENCHMARK to continue: ')).trim() === 'BENCHMARK';
  } finally {
    prompt.close();
  }
}

async function main() {
  const mode = process.argv[2];
  const benchmarkAudio = mode === '--benchmark-audio-entries';
  if (mode !== '--check' && mode !== '--start' && mode !== '--benchmark' && !benchmarkAudio) {
    console.log(
      'Usage: node scripts/chatgpt-local-sign-in.mjs --check|--start|--benchmark MODEL OUTPUT.local.json',
    );
    console.log('--benchmark-audio-entries MODEL FIRST.local.json SECOND.local.json OUTPUT.local.json');
    console.log('--check verifies the pinned SDK and Windows DPAPI with synthetic data only.');
    console.log('--start opens sign-in after a second local confirmation.');
    return;
  }
  if (process.platform !== 'win32') throw new Error('This local entrypoint requires Windows.');
  verifyDpapi();

  if (mode === '--check') {
    await loadSdk();
    console.log('Check passed: pinned local DevKit available and current-user DPAPI roundtrip passed.');
    console.log('No credential store was read, and no sign-in or API request was made.');
    return;
  }

  const storageBase = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  const storageDir = join(storageBase, 'BuddyBot', 'siwc');
  const clientOptions = {
    appName: 'Buddy Bot',
    appId: 'buddy-bot',
    redirectPort: 0,
    storageDir,
    credentialEncryption,
    sendHostId: true,
  };

  if (mode === '--benchmark' || benchmarkAudio) {
    const requestedModel = process.argv[3]?.trim();
    const outputPath = process.argv[benchmarkAudio ? 6 : 4];
    if (!requestedModel || !outputPath || process.argv.length !== (benchmarkAudio ? 7 : 5)) {
      throw new Error(`${mode} requires an exact model slug and an output path ending in .local.json.`);
    }
    await assertCorpusReportDestination(outputPath);
    let prepared;
    if (benchmarkAudio) {
      const [left, right] = await Promise.all([
        readComparisonReport(process.argv[4], 'Primo'),
        readComparisonReport(process.argv[5], 'Secondo'),
      ]);
      prepared = await prepareAudioEntryCorpus({ left, right });
    }
    if (!(await confirmBenchmark(requestedModel, outputPath, prepared))) {
      console.log('Benchmark cancelled; no cases were sent.');
      return;
    }
    try {
      let submit;
      if (!prepared || prepared.cases.some(({ transcript }) => transcript !== '')) {
        const sdk = await loadSdk();
        const client = sdk.createChatGPT(clientOptions);
        const session = await client.getSession();
        if (session.status !== 'connected' || !session.sharing) {
          fail('The saved session must be connected with ChatGPT plan usage enabled.');
          return;
        }
        const models = await client.listModels({ signal: AbortSignal.timeout(120_000) });
        if (!models.some((model) => model.slug === requestedModel)) {
          fail('The exact requested model is not available with the selected ChatGPT account.');
          return;
        }
        submit = (input) =>
          client.streamResponse({ model: requestedModel, input, signal: AbortSignal.timeout(120_000) });
      }
      const report = prepared
        ? await runAudioEntryCorpus({ model: requestedModel, submit, prepared })
        : await runTextCorpus({ model: requestedModel, submit });
      await writeCorpusReport(outputPath, report);
      const completed = report.results.filter(({ status }) => status === 'completed').length;
      const empty = report.results.filter(({ status }) => status === 'empty-source').length;
      const incomplete = report.results.length - completed - empty;
      console.log(`Corpus report written: ${outputPath}`);
      console.log(`Completed: ${completed}; not completed: ${incomplete}.`);
      if (prepared) console.log(`Empty STT sources skipped: ${empty}.`);
      if (incomplete > 0) process.exitCode = 1;
      return;
    } catch (error) {
      const safeCode =
        typeof error?.code === 'string' && /^[a-z0-9_]{1,60}$/i.test(error.code) ? ` (${error.code})` : '';
      throw new Error(`The local corpus benchmark did not complete${safeCode}.`);
    }
  }

  if (!(await confirmStart())) {
    console.log('No sign-in or API request was made.');
    return;
  }

  const sdk = await loadSdk();
  await mkdir(storageDir, { recursive: true });
  const client = sdk.createChatGPT(clientOptions);

  try {
    const session = await client.signIn();
    if (session.status !== 'connected' || !session.sharing) {
      console.log('ChatGPT plan-use consent was not enabled, so no inference request was sent.');
      return;
    }

    const models = await client.listModels();
    if (models.length === 0) throw new Error('No eligible models were returned for this ChatGPT account.');
    const requestedModel = process.env.BUDDY_CHATGPT_MODEL?.trim();
    const selectedModel = requestedModel
      ? models.find((model) => model.slug === requestedModel)
      : (models.find((model) => model.slug === 'gpt-6.2-sol') ?? models[0]);
    if (!selectedModel) throw new Error('BUDDY_CHATGPT_MODEL is not available for this ChatGPT account.');

    const result = await client.streamResponse({ model: selectedModel.slug, input: harmlessPrompt });
    if (!result.text.trim()) throw new Error('The response completed without text output.');
    console.log(`Sign-in and text smoke succeeded (model: ${selectedModel.displayName}).`);
    const modelIds = models
      .map((model) => model.slug)
      .filter((slug) => /^[a-z0-9][a-z0-9._-]{0,127}$/iu.test(slug));
    if (modelIds.length) console.log(`Available benchmark model IDs: ${modelIds.join(', ')}`);
    console.log('Response content and account credentials were not printed.');
  } catch (error) {
    const safeCode =
      typeof error?.code === 'string' && /^[a-z0-9_]{1,60}$/i.test(error.code) ? ` (${error.code})` : '';
    throw new Error(`The local sign-in or text smoke did not complete${safeCode}.`);
  }
}

main().catch((error) => fail(error instanceof Error ? error.message : 'an unexpected error occurred.'));
