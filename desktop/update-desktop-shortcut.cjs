const { spawnSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const { join } = require("node:path");

const update = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$desktop = [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)
if (-not $desktop) { throw 'Windows Desktop folder could not be located.' }
$out = (Get-Item -LiteralPath $env:CONTEXTLENS_SHORTCUT_OUT).FullName.TrimEnd('\') + '\'
$project = Split-Path -Parent $out.TrimEnd('\')
$localServer = Join-Path $project 'build\local-server.mjs'
$localArguments = '"' + $localServer + '" --open'
$displayName = 'New Neo 남서울대 챗봇'
$link = Join-Path $desktop ($displayName + '.lnk')
$previous = Join-Path $desktop 'ContextLens.lnk'
$legacy = Join-Path $desktop 'ContextLens 0.1.1.lnk'
$shell = New-Object -ComObject WScript.Shell

function Is-ContextLensTarget($value) {
    if (-not $value -or -not $value.StartsWith($out, [StringComparison]::OrdinalIgnoreCase)) { return $false }
    $relative = $value.Substring($out.Length)
    return $relative -match '^(?:[0-9]+\.[0-9]+\.[0-9]+(?:[-+.][a-zA-Z0-9.+-]+)?\\)?ContextLens-win32-x64\\ContextLens\.exe$'
}

function Is-LocalShortcut($item) {
    return $item -and [IO.Path]::GetFileName($item.TargetPath) -eq 'node.exe' -and $item.Arguments -eq $localArguments
}

function Read-SignatureStatus($path) {
    $security = Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1'
    Import-Module -Name $security
    return (Get-AuthenticodeSignature -LiteralPath $path).Status
}

if (Test-Path -LiteralPath $link) {
    $current = $shell.CreateShortcut($link)
    if (-not (Is-ContextLensTarget $current.TargetPath) -and -not (Is-LocalShortcut $current)) { throw 'The new shortcut name already points to a different app.' }
} elseif (Test-Path -LiteralPath $previous) {
    $current = $shell.CreateShortcut($previous)
    if (-not (Is-ContextLensTarget $current.TargetPath) -and -not (Is-LocalShortcut $current)) { throw 'The old shortcut points to a different app.' }
    Rename-Item -LiteralPath $previous -NewName ([IO.Path]::GetFileName($link))
    $current = $shell.CreateShortcut($link)
} elseif ($env:CONTEXTLENS_SHORTCUT_SETUP -ne '1' -and $env:CONTEXTLENS_SHORTCUT_MODE -ne 'local') {
    return
}

if ($env:CONTEXTLENS_SHORTCUT_MODE -eq 'local') {
    if (-not (Test-Path -LiteralPath $localServer)) { throw 'Build the ContextLens local server before creating its shortcut.' }
    $node = (Get-Item -LiteralPath $env:CONTEXTLENS_SHORTCUT_TARGET).FullName
    if ([IO.Path]::GetFileName($node) -ne 'node.exe' -or (Read-SignatureStatus $node) -ne 'Valid') { throw 'A Windows-verified Node.js executable is required.' }
    $shortcut = $shell.CreateShortcut($link)
    $shortcut.TargetPath = $node
    $shortcut.WorkingDirectory = $project
    $shortcut.Arguments = $localArguments
    $shortcut.WindowStyle = 7
    $shortcut.IconLocation = $node + ',0'
    $shortcut.Description = $displayName
    $shortcut.Save()
    $proof = $shell.CreateShortcut($link)
    if ($proof.TargetPath -ne $node -or -not (Is-LocalShortcut $proof)) { throw 'Local app shortcut verification failed.' }
    Write-Output ('Shortcut=' + $link)
    Write-Output ('LocalServer=' + $localServer)
    return
}

if ((Is-LocalShortcut $current) -and $env:CONTEXTLENS_SHORTCUT_SETUP -ne '1') {
    Write-Output 'Desktop shortcut already starts the ContextLens local app.'
    return
}

$target = (Get-Item -LiteralPath $env:CONTEXTLENS_SHORTCUT_TARGET).FullName
if (-not (Is-ContextLensTarget $target)) { throw 'The packaged target is outside the ContextLens build folder.' }
$working = Split-Path -Parent $target
if (-not (Test-Path -LiteralPath (Join-Path $working 'resources\app.asar'))) { throw 'The packaged app resources are missing.' }

if ($current.TargetPath -ne $target -and $env:CONTEXTLENS_SHORTCUT_VERIFIED -ne '1') {
    try {
        $signature = Read-SignatureStatus $target
    } catch {
        Write-Output 'Desktop shortcut kept: Windows could not check the new executable signature.'
        return
    }
    if ($signature -ne 'Valid') {
        Write-Output 'Desktop shortcut kept: the new build is unsigned or its signature could not be verified.'
        return
    }
}

if (-not $current -or $current.TargetPath -ne $target -or $current.WorkingDirectory -ne $working -or $current.Arguments) {
    $shortcut = $shell.CreateShortcut($link)
    $shortcut.TargetPath = $target
    $shortcut.WorkingDirectory = $working
    $shortcut.Arguments = ''
    $shortcut.WindowStyle = 1
    $shortcut.IconLocation = $target + ',0'
    $shortcut.Description = $displayName
    $shortcut.Save()
}

$proof = $shell.CreateShortcut($link)
if ($proof.TargetPath -ne $target -or $proof.WorkingDirectory -ne $working) { throw 'Desktop shortcut verification failed.' }
if ($env:CONTEXTLENS_SHORTCUT_SETUP -eq '1' -and (Test-Path -LiteralPath $legacy)) {
    $old = $shell.CreateShortcut($legacy)
    if (Is-ContextLensTarget $old.TargetPath) { Remove-Item -LiteralPath $legacy }
}
Write-Output ('Shortcut=' + $link)
Write-Output ('Target=' + $proof.TargetPath)
`;

function updateDesktopShortcut(version, { setup = false, verified = false, local = false } = {}) {
  if (process.platform !== "win32") return;
  if (!/^\d+\.\d+\.\d+(?:[-+.][a-zA-Z0-9.+-]+)?$/.test(version)) throw new Error("Invalid ContextLens package version.");
  const out = join(__dirname, "out");
  const target = local ? process.execPath : join(out, version, "ContextLens-win32-x64", "ContextLens.exe");
  if (!existsSync(target)) throw new Error(`Missing Windows build for version ${version}.`);
  const modernPowerShell = join(process.env.ProgramFiles ?? "C:\\Program Files", "PowerShell", "7", "pwsh.exe");
  const windowsPowerShell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const powershell = existsSync(modernPowerShell) ? modernPowerShell : windowsPowerShell;
  const script = Buffer.from(update, "utf16le").toString("base64");
  const result = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", script], {
    windowsHide: true,
    encoding: "utf8",
    env: {
      ...process.env,
      CONTEXTLENS_SHORTCUT_TARGET: target,
      CONTEXTLENS_SHORTCUT_OUT: out,
      CONTEXTLENS_SHORTCUT_SETUP: setup ? "1" : "0",
      CONTEXTLENS_SHORTCUT_VERIFIED: verified ? "1" : "0",
      CONTEXTLENS_SHORTCUT_MODE: local ? "local" : "packaged",
    },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || `Windows shortcut update returned ${result.status}.`);
  if (result.stdout.trim()) process.stdout.write(result.stdout);
}

module.exports = { updateDesktopShortcut };

if (require.main === module) {
  const verifiedVersion = process.argv.find(value => value.startsWith("--verified-version="))?.split("=", 2)[1];
  updateDesktopShortcut(verifiedVersion ?? require("./package.json").version, { setup: process.argv.includes("--setup"), verified: Boolean(verifiedVersion), local: process.argv.includes("--local") });
}
