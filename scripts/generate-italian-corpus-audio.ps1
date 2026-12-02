$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$alchemyDirectory = Join-Path $repoRoot '.alchemy'
[IO.Directory]::CreateDirectory($alchemyDirectory) | Out-Null
$alchemyRoot = (Resolve-Path -LiteralPath $alchemyDirectory).Path
$destination = Join-Path $alchemyRoot 't07-audio'
$resolvedParent = (Resolve-Path $alchemyRoot).Path
if (-not $resolvedParent.StartsWith($repoRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Output parent is outside repository.' }
$fullDestination = [IO.Path]::GetFullPath($destination)
if (-not $fullDestination.StartsWith($resolvedParent + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Output destination is outside .alchemy.' }
$corpusPath = Join-Path $repoRoot 'test/fixtures/italian-pilot-corpus.json'
$corpus = Get-Content -LiteralPath $corpusPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($corpus.locale -ne 'it-IT' -or $corpus.audio_scripts.Count -ne 20) { throw 'Expected exactly 20 it-IT audio scripts.' }
foreach ($case in $corpus.audio_scripts) {
  if ($case.id -notmatch '^IT-A[0-9]{2}$' -or [string]::IsNullOrWhiteSpace($case.reference_transcript)) { throw 'Unsafe ID or missing reference transcript.' }
}
Add-Type -AssemblyName System.Speech
$synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
try {
  $voice = $synth.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'it-IT' } | Select-Object -First 1
  if (-not $voice) { throw 'No enabled it-IT voice is installed.' }
  $synth.SelectVoice($voice.VoiceInfo.Name)
  if (-not (Test-Path -LiteralPath $destination)) { [IO.Directory]::CreateDirectory($destination) | Out-Null }
  foreach ($case in $corpus.audio_scripts) {
    $path = Join-Path $destination ($case.id + '.wav')
    $synth.SetOutputToWaveFile($path)
    $synth.Speak($case.reference_transcript)
    $synth.SetOutputToNull()
    $info = Get-Item -LiteralPath $path
    if ($info.Length -le 44) { throw "Generated audio is empty or too short: $($case.id)" }
    $stream = [IO.File]::OpenRead($path)
    try {
      $reader = [IO.BinaryReader]::new($stream)
      $riff = [Text.Encoding]::ASCII.GetString($reader.ReadBytes(4))
      [void]$reader.ReadUInt32()
      $wave = [Text.Encoding]::ASCII.GetString($reader.ReadBytes(4))
      if ($riff -ne 'RIFF' -or $wave -ne 'WAVE') { throw "Invalid RIFF/WAVE output: $($case.id)" }
    } finally { $stream.Dispose() }
  }
  $files = @(Get-ChildItem -LiteralPath $destination -File -Filter '*.wav')
  if ($files.Count -ne 20) { throw "Expected 20 WAV files; found $($files.Count)." }
  Write-Output "Generated and validated $($files.Count) WAV recordings using $($voice.VoiceInfo.Name) ($($voice.VoiceInfo.Culture.Name))."
} finally {
  $synth.Dispose()
}
