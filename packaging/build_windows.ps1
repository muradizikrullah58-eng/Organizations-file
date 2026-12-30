# Smart Media Archive Manager — Windows Build Script (True Standalone EXE + Portable ZIP + Multilingual Setup)
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$PkgJson = Get-Content (Join-Path $Root "package.json") -Raw | ConvertFrom-Json
$Version = if ($PkgJson.version) { $PkgJson.version } else { "1.1.0" }
$Timestamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddHHmmss")

Write-Host "==> 1/6 Bundling Node server (v$Version)..." -ForegroundColor Cyan
npm run build:bundle
if ($LASTEXITCODE -ne 0) { throw "npm run build:bundle failed with exit code $LASTEXITCODE" }

$ReleaseDir = Join-Path $Root "release"
$PortableDir = Join-Path $ReleaseDir "SmartMediaArchiveManager-Portable"
$StandaloneDir = Join-Path $ReleaseDir "standalone-stage"

if (Test-Path $PortableDir) { Remove-Item -Recurse -Force $PortableDir }
if (Test-Path $StandaloneDir) { Remove-Item -Recurse -Force $StandaloneDir }
New-Item -ItemType Directory -Force -Path $ReleaseDir | Out-Null
New-Item -ItemType Directory -Force -Path $PortableDir | Out-Null
New-Item -ItemType Directory -Force -Path $StandaloneDir | Out-Null

# Use committed multi-resolution app.ico (256..16px) or fall back to converting icon PNG
$SourcePng = Join-Path $Root "public\assets\aistudio\icon_5afc355e.png"
$IconPath = Join-Path $Root "installer\app.ico"
$HasIcon = Test-Path $IconPath
if (-not $HasIcon -and (Test-Path $SourcePng)) {
  try {
    Add-Type -AssemblyName System.Drawing
    $img = [System.Drawing.Image]::FromFile($SourcePng)
    $bmp = New-Object System.Drawing.Bitmap(256, 256)
    $gfx = [System.Drawing.Graphics]::FromImage($bmp)
    $gfx.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $gfx.DrawImage($img, 0, 0, 256, 256)
    $pngStream = New-Object System.IO.MemoryStream
    $bmp.Save($pngStream, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngBytes = $pngStream.ToArray()

    $fs = [System.IO.File]::Create($IconPath)
    $bw = New-Object System.IO.BinaryWriter($fs)
    $bw.Write([uint16]0)
    $bw.Write([uint16]1)
    $bw.Write([uint16]1)
    $bw.Write([byte]0)
    $bw.Write([byte]0)
    $bw.Write([byte]0)
    $bw.Write([byte]0)
    $bw.Write([uint16]1)
    $bw.Write([uint16]32)
    $bw.Write([uint32]$pngBytes.Length)
    $bw.Write([uint32]22)
    $bw.Write($pngBytes)
    $bw.Close()
    $fs.Close()
    $pngStream.Dispose()
    $gfx.Dispose()
    $bmp.Dispose()
    $img.Dispose()
    if (Test-Path $IconPath) { $HasIcon = $true }
  } catch {
    Write-Warning "Icon conversion skipped: $_"
  }
}

Write-Host "==> 2/6 Assembling Portable Edition..." -ForegroundColor Cyan
$NodeExe = (Get-Command node).Source
Copy-Item $NodeExe (Join-Path $PortableDir "node.exe")
Copy-Item (Join-Path $Root "dist\server.cjs") (Join-Path $PortableDir "server.cjs")
Copy-Item (Join-Path $Root "packaging\desktop_launcher.cjs") (Join-Path $PortableDir "desktop_launcher.cjs")
Copy-Item -Recurse (Join-Path $Root "browser_ui") (Join-Path $PortableDir "browser_ui")
New-Item -ItemType Directory -Force -Path (Join-Path $PortableDir "public") | Out-Null
Copy-Item -Recurse (Join-Path $Root "public\assets") (Join-Path $PortableDir "public\assets")
if ($HasIcon) { Copy-Item $IconPath (Join-Path $PortableDir "app.ico") }
foreach ($doc in @("LICENSE", "README.md", "GUIDE_FA.md", "CHANGELOG.md")) {
  $docPath = Join-Path $Root $doc
  if (Test-Path $docPath) { Copy-Item $docPath (Join-Path $PortableDir $doc) }
}

# Copy Python Telethon helper (telegram_service.py, requirements.txt, install_helper.bat)
$PyHelperSrc = Join-Path $Root "python_helper"
if (Test-Path $PyHelperSrc) {
  Copy-Item -Recurse $PyHelperSrc (Join-Path $PortableDir "python_helper")
}

# Bundle FFmpeg binaries into tools\ffmpeg\ (reuse local tools\ffmpeg if present, otherwise download static release)
$FfmpegOutDir = Join-Path $PortableDir "tools\ffmpeg"
New-Item -ItemType Directory -Force -Path $FfmpegOutDir | Out-Null
$LocalFfmpegDir = Join-Path $Root "tools\ffmpeg"
if ((Test-Path (Join-Path $LocalFfmpegDir "ffmpeg.exe")) -and (Test-Path (Join-Path $LocalFfmpegDir "ffprobe.exe"))) {
  Copy-Item (Join-Path $LocalFfmpegDir "ffmpeg.exe") $FfmpegOutDir
  Copy-Item (Join-Path $LocalFfmpegDir "ffprobe.exe") $FfmpegOutDir
  Write-Host "    Bundled local FFmpeg binaries from tools\ffmpeg" -ForegroundColor DarkGray
} elseif (-not $env:SMAM_SKIP_FFMPEG_DOWNLOAD) {
  $FfZip = Join-Path $StandaloneDir "ffmpeg-release-essentials.zip"
  $FfExtract = Join-Path $StandaloneDir "ffmpeg-extract"
  try {
    Write-Host "    Downloading static FFmpeg essentials for Windows..." -ForegroundColor DarkGray
    Invoke-WebRequest -Uri "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip" -OutFile $FfZip -UseBasicParsing -TimeoutSec 180
    Expand-Archive -Path $FfZip -DestinationPath $FfExtract -Force
    $FoundFf = Get-ChildItem -Path $FfExtract -Recurse -Filter "ffmpeg.exe" | Select-Object -First 1
    $FoundFp = Get-ChildItem -Path $FfExtract -Recurse -Filter "ffprobe.exe" | Select-Object -First 1
    if ($FoundFf) { Copy-Item $FoundFf.FullName (Join-Path $FfmpegOutDir "ffmpeg.exe") }
    if ($FoundFp) { Copy-Item $FoundFp.FullName (Join-Path $FfmpegOutDir "ffprobe.exe") }
    if ($FoundFf -and $FoundFp) {
      Write-Host "    Bundled FFmpeg & FFprobe into tools\ffmpeg" -ForegroundColor Green
    } else {
      Write-Warning "FFmpeg archive extracted without ffmpeg.exe/ffprobe.exe."
    }
  } catch {
    Write-Warning "Could not download FFmpeg automatically ($_). Users can place ffmpeg.exe and ffprobe.exe into tools\ffmpeg or install FFmpeg on PATH."
  }
}

@"
@echo off
title Smart Media Archive Manager (Portable)
cd /d "%~dp0"
set SMAM_ROOT=%~dp0
set HOST=127.0.0.1
"%~dp0node.exe" "%~dp0desktop_launcher.cjs"
if %errorlevel% neq 0 (
  echo [ERROR] Launcher exited with code %errorlevel%. Check %%LOCALAPPDATA%%\SmartMediaArchiveManager\logs\launcher.log
  pause
  exit /b %errorlevel%
)
"@ | Out-File -Encoding ascii (Join-Path $PortableDir "Start-Portable.bat")

@"
@echo off
title Smart Media Archive Manager (Browser)
cd /d "%~dp0"
set SMAM_ROOT=%~dp0
set HOST=127.0.0.1
"%~dp0node.exe" "%~dp0desktop_launcher.cjs" --browser
if %errorlevel% neq 0 (
  echo [ERROR] Launcher exited with code %errorlevel%. Check %%LOCALAPPDATA%%\SmartMediaArchiveManager\logs\launcher.log
  pause
  exit /b %errorlevel%
)
"@ | Out-File -Encoding ascii (Join-Path $PortableDir "Start-Browser.bat")

function New-LauncherSource {
  param([string]$CacheFolderName)
  return @"
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows.Forms;

class Program {
  static string GetLogFile() {
    string dir = Path.Combine(
      Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
      "SmartMediaArchiveManager",
      "logs"
    );
    Directory.CreateDirectory(dir);
    return Path.Combine(dir, "exe-launcher.log");
  }

  static void WriteLog(string level, string message) {
    try {
      string line = "[" + DateTime.UtcNow.ToString("o") + "] [" + level + "] " + message.Replace("\r", " ").Replace("\n", " | ") + Environment.NewLine;
      File.AppendAllText(GetLogFile(), line);
    } catch { }
  }

  static void ShowFatal(string message) {
    WriteLog("ERROR", message);
    string logPath = "";
    try { logPath = GetLogFile(); } catch { }
    try {
      MessageBox.Show(
        message + (string.IsNullOrEmpty(logPath) ? "" : ("\n\nLog file:\n" + logPath)),
        "Smart Media Archive Manager - Error",
        MessageBoxButtons.OK,
        MessageBoxIcon.Error
      );
    } catch { }
  }

  [STAThread]
  static void Main(string[] args) {
    try {
      string exeDir = AppDomain.CurrentDomain.BaseDirectory;
      string localNode = Path.Combine(exeDir, "node.exe");
      string localLauncher = Path.Combine(exeDir, "desktop_launcher.cjs");
      string rootDir = exeDir;

      if (!File.Exists(localNode)) {
        // Unique per-build cache folder so new EXE builds NEVER reuse stale runtime caches
        string cacheDir = Path.Combine(
          Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
          "SmartMediaArchiveManager",
          "$CacheFolderName"
        );
        string cachedNode = Path.Combine(cacheDir, "node.exe");

        if (!File.Exists(cachedNode)) {
          WriteLog("INFO", "Extracting runtime payload to " + cacheDir);
          string tempZip = Path.Combine(Path.GetTempPath(), "smam-runtime-" + Guid.NewGuid().ToString("N") + ".zip");
          bool extracted = false;

          try {
            using (Stream resStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("SmartMediaArchiveManager.payload.zip")) {
              if (resStream != null) {
                using (FileStream fs = File.Create(tempZip)) {
                  resStream.CopyTo(fs);
                }
                if (Directory.Exists(cacheDir)) Directory.Delete(cacheDir, true);
                Directory.CreateDirectory(cacheDir);
                ZipFile.ExtractToDirectory(tempZip, cacheDir);
                extracted = File.Exists(cachedNode);
              }
            }
          } finally {
            if (File.Exists(tempZip)) {
              try { File.Delete(tempZip); } catch { }
            }
          }

          if (!extracted) {
            string externalZip = Path.Combine(exeDir, "SmartMediaArchiveManager-Portable-win64.zip");
            if (File.Exists(externalZip)) {
              WriteLog("INFO", "Extracting external portable zip to " + cacheDir);
              if (Directory.Exists(cacheDir)) Directory.Delete(cacheDir, true);
              Directory.CreateDirectory(cacheDir);
              ZipFile.ExtractToDirectory(externalZip, cacheDir);
            }
          }
        }

        if (File.Exists(cachedNode)) {
          rootDir = cacheDir;
          localNode = cachedNode;
          localLauncher = Path.Combine(cacheDir, "desktop_launcher.cjs");
        } else {
          throw new FileNotFoundException("Runtime node.exe could not be extracted or located.");
        }
      }

      if (!File.Exists(localLauncher)) {
        throw new FileNotFoundException("Launcher script not found: " + localLauncher);
      }

      WriteLog("INFO", "Starting node launcher from " + rootDir);
      var psi = new ProcessStartInfo {
        FileName = localNode,
        Arguments = "\"" + localLauncher + "\"" + (args.Length > 0 ? " " + string.Join(" ", args) : ""),
        WorkingDirectory = rootDir,
        UseShellExecute = false,
        CreateNoWindow = true,
        RedirectStandardError = true
      };
      psi.EnvironmentVariables["SMAM_ROOT"] = rootDir;
      psi.EnvironmentVariables["HOST"] = "127.0.0.1";

      Process proc = Process.Start(psi);
      if (proc == null) {
        throw new InvalidOperationException("Failed to start Node.js process.");
      }

      // Briefly monitor startup so immediate crashes are logged and shown to the user
      if (proc.WaitForExit(1500)) {
        string stderr = "";
        try { stderr = proc.StandardError.ReadToEnd(); } catch { }
        if (proc.ExitCode != 0) {
          ShowFatal("Smart Media Archive Manager stopped unexpectedly (exit code " + proc.ExitCode + ").\n" + stderr);
        }
      }
    } catch (Exception ex) {
      ShowFatal("Failed to launch Smart Media Archive Manager:\n" + ex.Message + "\n" + ex.StackTrace);
    }
  }
}
"@
}

Write-Host "==> 3/6 Building Portable Stub Launcher EXE..." -ForegroundColor Cyan
$Csc = Get-ChildItem "C:\Windows\Microsoft.NET\Framework64\v4*\csc.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $Csc) {
  $Csc = Get-ChildItem "C:\Windows\Microsoft.NET\Framework\v4*\csc.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
}
if (-not $Csc) {
  throw "Could not locate .NET Framework csc.exe required to build Windows .exe binaries."
}

$IconArg = @()
if ($HasIcon) { $IconArg = @("/win32icon:$IconPath") }
$CscRefs = @("/r:System.IO.Compression.dll", "/r:System.IO.Compression.FileSystem.dll", "/r:System.Windows.Forms.dll")

$PortableCsPath = Join-Path $StandaloneDir "Launcher-Portable.cs"
(New-LauncherSource -CacheFolderName "runtime-$Version-portable-$Timestamp") | Out-File -Encoding utf8 $PortableCsPath

$PortableExe = Join-Path $PortableDir "SmartMediaArchiveManager.exe"
& $Csc.FullName /nologo /target:winexe @CscRefs @IconArg /out:$PortableExe $PortableCsPath
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $PortableExe)) {
  throw "Failed to compile Portable launcher EXE."
}

Write-Host "==> 4/6 Creating Portable ZIP archive..." -ForegroundColor Cyan
$PortableZip = Join-Path $ReleaseDir "SmartMediaArchiveManager-Portable-win64.zip"
if (Test-Path $PortableZip) { Remove-Item -Force $PortableZip }
Compress-Archive -Path (Join-Path $PortableDir "*") -DestinationPath $PortableZip -CompressionLevel Optimal
if (-not (Test-Path $PortableZip)) {
  throw "Failed to create $PortableZip"
}

Write-Host "==> 5/6 Building True Standalone Single-File EXE (unique build cache ID)..." -ForegroundColor Cyan
$ZipHash = (Get-FileHash -Path $PortableZip -Algorithm SHA256).Hash.Substring(0, 12).ToLower()
$BuildId = "$Version-$Timestamp-$ZipHash"
$StandaloneCsPath = Join-Path $StandaloneDir "Launcher-Standalone.cs"
(New-LauncherSource -CacheFolderName "runtime-$BuildId") | Out-File -Encoding utf8 $StandaloneCsPath
Write-Host "    Cache folder for this build: runtime-$BuildId" -ForegroundColor DarkGray

$StandaloneExe = Join-Path $ReleaseDir "SmartMediaArchiveManager.exe"
if (Test-Path $StandaloneExe) { Remove-Item -Force $StandaloneExe }
& $Csc.FullName /nologo /target:winexe @CscRefs @IconArg /resource:"$PortableZip,SmartMediaArchiveManager.payload.zip" /out:$StandaloneExe $StandaloneCsPath
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $StandaloneExe)) {
  throw "Failed to compile Standalone Single-File EXE."
}

Write-Host "==> 6/6 Compiling Windows Setup Installer (Inno Setup)..." -ForegroundColor Cyan
$Iscc = @(
  "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
  "${env:ProgramFiles}\Inno Setup 6\ISCC.exe",
  (Get-Command iscc -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue)
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

if ($Iscc) {
  & $Iscc (Join-Path $Root "installer\setup.iss")
  $SetupExe = Join-Path $ReleaseDir "SmartMediaArchiveManager-Setup.exe"
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $SetupExe)) {
    throw "Inno Setup failed (exit $LASTEXITCODE) without producing $SetupExe"
  }
  Write-Host "Setup Installer created: $SetupExe" -ForegroundColor Green
} else {
  Write-Warning "Inno Setup (ISCC.exe) not found. Portable ZIP and Standalone EXE built in $ReleaseDir; install Inno Setup 6 or push to GitHub to auto-build Setup.exe."
}

Remove-Item -Recurse -Force $StandaloneDir -ErrorAction SilentlyContinue
Write-Host "Done! Windows release artifacts ready in: $ReleaseDir" -ForegroundColor Green
