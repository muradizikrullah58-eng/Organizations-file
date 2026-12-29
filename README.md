# Smart Media Archive Manager

**Bilingual Documentation: [English](#-english-documentation) | [فارسی / دری](#-راهنمای-فارسی--دری)**

[![Open Source License: MIT](https://img.shields.io/badge/License-MIT-amber.svg)](LICENSE)
[![Languages: 9](https://img.shields.io/badge/Languages-9%20(FA%2C%20EN%2C%20TR%2C%20AR%2C%20ES%2C%20FR%2C%20DE%2C%20RU%2C%20JA)-blue.svg)](#multi-language-support)

---

## 🌐 English Documentation

**Smart Media Archive Manager** is an open-source, multi-language desktop & web application for scanning, organizing, searching across scripts/aliases (Persian, English, Latin/Romaji), detecting missing or duplicate episodes/chapters, managing drives, and integrating Telegram channel workflows safely.

### Key Features
- **Multi-Language Interface (9 Languages + Auto RTL/LTR)**:
  - Persian (`فارسی` — RTL), English (`en` — LTR), Turkish (`Türkçe` — LTR), Arabic (`العربية` — RTL), Spanish (`Español`), French (`Français`), German (`Deutsch`), Russian (`Русский`), Japanese (`日本語`).
- **Day & Night Themes + 5 Color Palettes**:
  - Instant Dark/Light toggle with Amber, Blue, Emerald, Violet, and Rose accent themes persisted locally.
- **Full Drive Management (Add, Delete, Restore Defaults)**:
  - Add custom drives or folders by bare drive letter (`G:`, `H:`, `I:`) or full path (`G:\Anime`), delete any drive safely (never deletes real disk files), or restore default drives anytime.
- **One-Click Auto-Scan & Multi-Script Search**:
  - Type or paste a drive letter (`D:`, `E:`) or bilingual title (e.g. `مرتد جاودانه` → `Xian Ni`, `شکارچی شیطان` → `Cang Yuan Tu`) to scan, search, and audit missing episodes in one step.
- **All-in-One Automated Tools**:
  - Autopilot pipeline, Sort by Year, Clean Downloads, FixNames, Duplicate Folder Finder, Live AniList Missing Anime checker, Marvel/DC Checklist, and Weekly Airing Tracker.
- **Dedicated Telegram API & Bulk Channel Manager**:
  - Separate `api_id`, masked `api_hash` (with reveal toggle), optional SOCKS5 proxy, 26 built-in channels, and bulk `t.me/` + `@handle` importer.
- **Analytics, Export & Shortcuts**:
  - Visual storage & media-type breakdown bars, one-click **JSON Backup Export**, **Missing Episodes CSV Export**, bulk alias importer, and `/` or `Ctrl+K` quick search shortcut.
- **Copy / Paste / Clear Controls** everywhere with sandbox-safe clipboard fallbacks.

### Download & Run on Windows (Setup / EXE / Portable)
1. **Releases (Recommended for non-developers)**:
   - Open the GitHub **Releases** (or **Actions**) tab to download:
     - **Windows Setup Installer**: `SmartMediaArchiveManager-Setup.exe`
     - **Standalone Executable**: `SmartMediaArchiveManager.exe`
     - **Portable Edition (No Install)**: `SmartMediaArchiveManager-Portable-win64.zip`
2. **Run or Build from Source on Windows**:
   - Install **Node.js 20+** (LTS).
   - Double-click **`install.bat`** once.
   - Run Desktop App window: **`run_desktop.bat`**
   - Run in Browser (`http://127.0.0.1:3000`): **`run_browser.bat`**
   - Build EXE + Portable + Setup Installer locally: **`build_exe.bat`** (outputs inside `release/`)

### Developer & Open Source Commands
```bash
npm install
npm run dev          # Start server + UI at http://localhost:3000
npm test             # Run unit tests (node:test via tsx)
npm run lint         # TypeScript type-check (tsc --noEmit)
npm run build        # Build frontend assets
npm run build:bundle # Bundle standalone Node server (dist/server.cjs)
```

---

## 🇮🇷 راهنمای فارسی / دری

**Smart Media Archive Manager** یک نرم‌افزار آزاد و متن‌باز (Open Source) برای مدیریت هوشمند آرشیو انیمه، دونگهوا، مانهوا، فیلم و سریال با پشتیبانی کامل از **۹ زبان بین‌المللی**، جست‌وجوی چنداسمی، تشخیص قسمت‌ها و چپترهای ناقص، مدیریت کامل درایوها و ابزارهای خودکار است.

### امکانات اصلی
- **چندزبانگی کامل (۹ زبان زنده دنیا با تغییر خودکار چپ‌چین و راست‌چین)**:
  - فارسی (RTL)، انگلیسی (English)، ترکی استانبولی (Türkçe)، عربی (العربية)، اسپانیایی، فرانسوی، آلمانی، روسی و ژاپنی.
- **حالت شب و روز + ۵ رنگ‌بندی دلخواه**:
  - تغییر فوری بین حالت تاریک و روشن و انتخاب رنگ‌های طلایی، آبی، زمردی، بنفش و یاقوتی.
- **مدیریت کامل درایوها (افزودن، حذف و بازگردانی)**:
  - اضافه کردن سریع درایوهای جدید (مثل `G:` یا `H:` یا مسیر کامل پوشه)، حذف هر درایو بدون دست زدن به فایل‌های واقعی روی هارد، و دکمه بازگردانی درایوهای پیش‌فرض.
- **اسکن خودکار با یک کلیک و جست‌وجوی چنداسمی**:
  - با وارد کردن نام درایو (`D:`) یا نام فارسی/انگلیسی اثر، خودش درایو را اسکن و قسمت‌های افتاده یا تکراری را گزارش می‌دهد.
- **ابزارهای خودکار یکپارچه (All-in-One)**:
  - اتوپایلوت، مرتب‌سازی سالانه، پاکسازی دانلودها، اصلاح نام پوشه‌ها، تشخیص تکراری‌ها، بررسی زنده AniList، چک‌لیست Marvel/DC و پخش هفتگی.
- **پنل اختصاصی تلگرام (API ID و API Hash جداگانه)**:
  - فیلدهای جداگانه برای `api_id` و `api_hash` (همراه با دکمه نمایش/مخفی، پیست و کپی)، پراکسی اختیاری و افزودن گروهی کانال‌ها.
- **نمودار تحلیل فضا و خروجی پشتیبان**:
  - نمایش گرافیکی سهم هر نوع رسانه و مصرف فضای درایوها، دکمه دانلود **فایل پشتیبان JSON** و **خروجی CSV قسمت‌های ناقص**، و کلید میانبر `/` یا `Ctrl+K`.

### اجرا و دریافت نسخه ویندوز (Setup / EXE / Portable)
1. **دریافت فایل آماده از گیت‌هاب**:
   - در بخش **Releases** یا **Actions** مخزن گیت‌هاب می‌توانید هر سه نسخه آماده را دریافت کنید:
     - **فایل نصبی (Setup)**: `SmartMediaArchiveManager-Setup.exe`
     - **فایل اجرایی مستقل (EXE)**: `SmartMediaArchiveManager.exe`
     - **نسخه قابل حمل (Portable بدون نیاز به نصب)**: `SmartMediaArchiveManager-Portable-win64.zip`
2. **اجرا و ساخت مستقیم روی ویندوز از روی سورس**:
   - ابتدا **Node.js 20+** را نصب کنید.
   - یک بار روی **`install.bat`** کلیک کنید.
   - اجرای پنجره دسکتاپ: **`run_desktop.bat`**
   - اجرای نسخه مرورگر: **`run_browser.bat`**
   - ساخت هم‌زمان فایل EXE، Portable و Setup داخل پوشه `release\`: **`build_exe.bat`**

---

## 🤝 Contributing & Open Source (مشارکت در توسعه)

This project is open source under the **[MIT License](LICENSE)** — anyone can fork, customize, add new languages, improve parsers, or open Pull Requests. See [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`GUIDE_FA.md`](GUIDE_FA.md) for details.
