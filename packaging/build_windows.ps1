# Smart Media Archive Manager — Windows Build Script (EXE + Portable + Setup Installer)
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host "==> 1/5 Running unit tests & bundling Node server..." -ForegroundColor Cyan
npm run build:bundle

$ReleaseDir = Join-Path $Root "release"
$PortableDir = Join-Path $ReleaseDir "SmartMediaArchiveManager-Portable"
$StandaloneDir = Join-Path $ReleaseDir "standalone-stage"

if (Test-Path $PortableDir) { Remove-Item -Recurse -Force $PortableDir }
if (Test-Path $StandaloneDir) { Remove-Item -Recurse -Force $StandaloneDir }
New-Item -ItemType Directory -Force -Path $PortableDir | Out-Null
New-Item -ItemType Directory -Force -Path $StandaloneDir | Out-Null

Write-Host "==> 2/5 Assembling Portable Edition..." -ForegroundColor Cyan
$NodeExe = (Get-Command node).Source
Copy-Item $NodeExe (Join-Path $PortableDir "node.exe")
Copy-Item (Join-Path $Root "dist\server.cjs") (Join-Path $PortableDir "server.cjs")
Copy-Item (Join-Path $Root "packaging\desktop_launcher.cjs") (Join-Path $PortableDir "desktop_launcher.cjs")
Copy-Item -Recurse (Join-Path $Root "browser_ui") (Join-Path $PortableDir "browser_ui")
New-Item -ItemType Directory -Force -Path (Join-Path $PortableDir "public") | Out-Null
Copy-Item -Recurse (Join-Path $Root "public\assets") (Join-Path $PortableDir "public\assets")
Copy-Item (Join-Path $Root "LICENSE") (Join-Path $PortableDir "LICENSE")
Copy-Item (Join-Path $Root "README.md") (Join-Path $PortableDir "README.md")
Copy-Item (Join-Path $Root "GUIDE_FA.md") (Join-Path $PortableDir "GUIDE_FA.md")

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

# Create a lightweight native Windows EXE wrapper inside Portable & Release via C# (.NET Framework csc.exe)
Write-Host "==> 3/5 Building Standalone Windows EXE..." -ForegroundColor Cyan
$Csc = Get-ChildItem "C:\Windows\Microsoft.NET\Framework64\v4*\csc.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
if ($Csc) {
  $CsSource = @"
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;

class Program {
  static void Main(string[] args) {
    string exeDir = AppDomain.CurrentDomain.BaseDirectory;
    string localNode = Path.Combine(exeDir, "node.exe");
    string localLauncher = Path.Combine(exeDir, "desktop_launcher.cjs");
    string rootDir = exeDir;
    if (!File.Exists(localNode)) {
      string cacheDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SmartMediaArchiveManager", "runtime-1.1.0");
      string payloadZip = Path.Combine(exeDir, "SmartMediaArchiveManager-Portable-win64.zip");
      if (File.Exists(payloadZip) && !File.Exists(Path.Combine(cacheDir, "node.exe"))) {
        Directory.CreateDirectory(cacheDir);
        ZipFile.ExtractToDirectory(payloadZip, cacheDir);
      }
      if (File.Exists(Path.Combine(cacheDir, "node.exe"))) {
        rootDir = cacheDir;
        localNode = Path.Combine(cacheDir, "node.exe");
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
      UseShellExecute = false
    };
    psi.EnvironmentVariables["SMAM_ROOT"] = rootDir;
    Process.Start(psi);
  }
}
"@
  $CsPath = Join-Path $StandaloneDir "Launcher.cs"
  $CsSource | Out-File -Encoding utf8 $CsPath
  & $Csc.FullName /nologo /target:winexe /r:System.IO.Compression.FileSystem.dll /out:(Join-Path $PortableDir "SmartMediaArchiveManager.exe") $CsPath
  Copy-Item (Join-Path $PortableDir "SmartMediaArchiveManager.exe") (Join-Path $ReleaseDir "SmartMediaArchiveManager.exe")
} else {
  Write-Warning "csc.exe not found; skipping native .exe launcher stub."
}

Write-Host "==> 4/5 Creating Portable ZIP archive..." -ForegroundColor Cyan
$PortableZip = Join-Path $ReleaseDir "SmartMediaArchiveManager-Portable-win64.zip"
if (Test-Path $PortableZip) { Remove-Item -Force $PortableZip }
Compress-Archive -Path (Join-Path $PortableDir "*") -DestinationPath $PortableZip -CompressionLevel Optimal

Write-Host "==> 5/5 Compiling Windows Setup Installer (Inno Setup)..." -ForegroundColor Cyan
$Iscc = @(
  "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
  "${env:ProgramFiles}\Inno Setup 6\ISCC.exe",
  (Get-Command iscc -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue)
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

if ($Iscc) {
  & $Iscc (Join-Path $Root "installer\setup.iss")
  Write-Host "Setup Installer created inside $ReleaseDir" -ForegroundColor Green
} else {
  Write-Warning "Inno Setup (ISCC.exe) not found. Portable ZIP and EXE built in $ReleaseDir; install Inno Setup 6 or push to GitHub Actions to auto-build Setup.exe."
}

Remove-Item -Recurse -Force $StandaloneDir -ErrorAction SilentlyContinue
Write-Host "Done! Artifacts available in: $ReleaseDir" -ForegroundColor Green
