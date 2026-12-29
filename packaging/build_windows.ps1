# Smart Media Archive Manager — Windows Build Script (True Standalone EXE + Portable ZIP + Multilingual Setup)
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$Version = "1.1.0"

Write-Host "==> 1/6 Bundling Node server..." -ForegroundColor Cyan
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
    $bw.Write([uint16]0)        # Reserved
    $bw.Write([uint16]1)        # Type: ICO
    $bw.Write([uint16]1)        # Count: 1 image
    $bw.Write([byte]0)          # Width (0 = 256px)
    $bw.Write([byte]0)          # Height (0 = 256px)
    $bw.Write([byte]0)          # Color count
    $bw.Write([byte]0)          # Reserved
    $bw.Write([uint16]1)        # Planes
    $bw.Write([uint16]32)       # Bit count
    $bw.Write([uint32]$pngBytes.Length)
    $bw.Write([uint32]22)       # Offset to image data (6 + 16)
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

@"
@echo off
title Smart Media Archive Manager (Portable)
cd /d "%~dp0"
set SMAM_ROOT=%~dp0
"%~dp0node.exe" "%~dp0desktop_launcher.cjs"
"@ | Out-File -Encoding ascii (Join-Path $PortableDir "Start-Portable.bat")

@"
@echo off
title Smart Media Archive Manager (Browser)
cd /d "%~dp0"
set SMAM_ROOT=%~dp0
"%~dp0node.exe" "%~dp0desktop_launcher.cjs" --browser
"@ | Out-File -Encoding ascii (Join-Path $PortableDir "Start-Browser.bat")

Write-Host "==> 3/6 Building Portable Stub Launcher EXE..." -ForegroundColor Cyan
$Csc = Get-ChildItem "C:\Windows\Microsoft.NET\Framework64\v4*\csc.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $Csc) {
  $Csc = Get-ChildItem "C:\Windows\Microsoft.NET\Framework\v4*\csc.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
}
if (-not $Csc) {
  throw "Could not locate .NET Framework csc.exe required to build Windows .exe binaries."
}

$CsSource = @"
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;

class Program {
  static void Main(string[] args) {
    string exeDir = AppDomain.CurrentDomain.BaseDirectory;
    string localNode = Path.Combine(exeDir, "node.exe");
    string localLauncher = Path.Combine(exeDir, "desktop_launcher.cjs");
    string rootDir = exeDir;

    if (!File.Exists(localNode)) {
      string cacheDir = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "SmartMediaArchiveManager",
        "runtime-$Version"
      );
      string cachedNode = Path.Combine(cacheDir, "node.exe");

      if (!File.Exists(cachedNode)) {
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
          if (File.Exists(tempZip)) File.Delete(tempZip);
        }

        if (!extracted) {
          string externalZip = Path.Combine(exeDir, "SmartMediaArchiveManager-Portable-win64.zip");
          if (File.Exists(externalZip)) {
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
        localNode = "node";
        localLauncher = Path.Combine(exeDir, "desktop_launcher.cjs");
      }
    }

    var psi = new ProcessStartInfo {
      FileName = localNode,
      Arguments = "\"" + localLauncher + "\"" + (args.Length > 0 ? " " + string.Join(" ", args) : ""),
      WorkingDirectory = rootDir,
      UseShellExecute = false,
      CreateNoWindow = true
    };
    psi.EnvironmentVariables["SMAM_ROOT"] = rootDir;
    Process.Start(psi);
  }
}
"@

$CsPath = Join-Path $StandaloneDir "Launcher.cs"
$CsSource | Out-File -Encoding utf8 $CsPath

$IconArg = @()
if ($HasIcon) { $IconArg = @("/win32icon:$IconPath") }

# Build light launcher inside Portable directory (no embedded payload zip needed because files live beside it)
$PortableExe = Join-Path $PortableDir "SmartMediaArchiveManager.exe"
& $Csc.FullName /nologo /target:winexe /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll @IconArg /out:$PortableExe $CsPath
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

Write-Host "==> 5/6 Building True Standalone Single-File EXE..." -ForegroundColor Cyan
$StandaloneExe = Join-Path $ReleaseDir "SmartMediaArchiveManager.exe"
if (Test-Path $StandaloneExe) { Remove-Item -Force $StandaloneExe }
& $Csc.FullName /nologo /target:winexe /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll @IconArg /resource:"$PortableZip,SmartMediaArchiveManager.payload.zip" /out:$StandaloneExe $CsPath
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
