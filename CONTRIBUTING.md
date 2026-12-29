# Contributing to Smart Media Archive Manager (مشارکت در توسعه اپن‌سورس)

Thank you for helping improve **Smart Media Archive Manager**! This repository is licensed under the **MIT License**, meaning anyone can fork, modify, customize, translate, and redistribute it freely.

## Project Structure
- `server.ts` — Express API server & static UI host
- `server/` — Core TypeScript logic (scanner store, metadata parser, episode analyzer, posters lookup, All-in-One tools, and unit tests in `server/logic.test.ts`)
- `browser_ui/` — Frontend SPA (`index.html`, `css/styles.css`, `js/i18n.js`, `js/app.js`)
- `packaging/` — Windows desktop launcher (`desktop_launcher.cjs`) and Windows EXE/Portable/Setup builder (`build_windows.ps1`)
- `installer/setup.iss` — Inno Setup script for building `SmartMediaArchiveManager-Setup.exe`
- `.github/workflows/build-windows.yml` — Automated GitHub Actions pipeline to compile Portable ZIP, Standalone `.exe`, and Setup Installer on Windows

## Adding a New Language (افزودن زبان جدید)
1. Open `browser_ui/js/i18n.js`.
2. Add your language object to `LANGUAGES` (e.g. `{ code: "it", name: "Italiano", english: "Italian", dir: "ltr", locale: "it-IT" }`).
3. Add matching keys inside `TRANSLATIONS.it`.
4. Run `npm test` to automatically verify that all keys match and `dir` is valid.

## Running Tests & Verification (اجرای تست‌ها)
```bash
npm install
npm test
npm run lint
npm run build:bundle
```

## راهنمای سریع برای توسعه‌دهندگان فارسی‌زبان
- برای تغییر ظاهر و رنگ‌بندی: فایل `browser_ui/css/styles.css` را ویرایش کنید.
- برای افزودن یا تغییر متن‌ها و زبان‌ها: فایل `browser_ui/js/i18n.js` را ویرایش کنید.
- برای تغییر منطق جست‌وجو، درایوها یا APIها: فایل‌های پوشه `server/` و `server.ts` را تغییر دهید و سپس با `npm test` تست کنید.
- برای ساخت فایل نصبی و پرتابل روی ویندوز: اسکریپت `build_exe.bat` را اجرا کنید یا تغییرات را به گیت‌هاب Push کنید تا GitHub Actions به‌صورت خودکار نسخه‌های جدید را بسازد.
