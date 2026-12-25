# Insta Shorts Bot

Telegram botga video yoki YouTube havolasini yuborasiz. Bot eng qiziq joyini topadi, 9:16 short qiladi, sarlavha va subtitr qo'yadi, post matnini yozadi. Siz tugmani bossangiz, Instagram'ga Reels bo'lib chiqadi.

## 1. Kalitlarni yig'ish

| O'zgaruvchi | Qayerdan |
|---|---|
| `BOT_TOKEN` | Telegram'da [@BotFather](https://t.me/BotFather) → `/newbot` |
| `ADMIN_IDS` | Birinchi marta bo'sh qoldiring. Bot ishga tushgach unga `/id` yozing |
| `DATABASE_URL` | [neon.tech](https://neon.tech) → New project → Connect → connection string |
| `GEMINI_API_KEY` | https://aistudio.google.com/apikey |
| `IG_ACCESS_TOKEN` | Pastda, 2-bo'lim |

Jadvallarni bot Neon'da o'zi yaratadi.

## 2. Instagram tokeni

1. Instagram akkaunt **professional** (Business yoki Creator) bo'lsin: Instagram sozlamalarida bepul o'zgartiriladi.
2. https://developers.facebook.com → My Apps → Create App. Ilovaga **Instagram** mahsulotini qo'shing.
3. Chap menyu: **Instagram → API setup with Instagram login**.
4. Akkauntingizni qo'shib, yonidagi **Generate token** ni bosing va Instagram'ga kiring. `instagram_business_basic` va `instagram_business_content_publish` ruxsatlari kerak.
5. Tokenni `IG_ACCESS_TOKEN` ga yozing.

Token 60 kun yashaydi. Bot uni haftada bir o'zi yangilaydi. Bot 60 kun umuman ishlamasa, yangi token olish kerak.

## 3. Render'ga qo'yish

1. Papkani GitHub'ga **private** repo qilib yuklang. `.env` ni yuklamang (`.gitignore` da turibdi).
2. Render → **New → Blueprint** → reponi tanlang. `render.yaml` o'qiladi va kalitlar so'raladi.
3. Deploy tugagach botga `/id` yozing. Chiqqan raqamni Render → Environment → `ADMIN_IDS` ga qo'ying.
4. Botga `/holat` yozing. Instagram nomingiz chiqsa, hammasi ulangan.

## Kompyuterda sinash

Node 22+, `ffmpeg` va `yt-dlp` kerak (`pip install "yt-dlp[default]"`).

```
npm install
cp .env.example .env    # to'ldiring
npm run dev
```

Kompyuterda Instagram'ga joylash ishlamaydi: Instagram videoni ochiq internetdan oladi. Render va kompyuterda bir xil `BOT_TOKEN` ni bir vaqtda ishlatmang.

## Buyruqlar

- `/yukla` – 20 MB dan katta video uchun yuklash sahifasi
- `/sozlama` – xira fon yoki to'liq ekran, subtitr, 30/60/90 soniya
- `/holat` – Instagram ulanishi

## Muammolar

- **YouTube videoni bermadi.** YouTube server IP'larini ko'pincha bloklaydi. Videoning faylini yuboring.
- **YouTube avval ishlab, keyin to'xtadi.** yt-dlp eskirgan. Render → Manual Deploy → *Clear build cache & deploy*.
- **Birinchi javob kech keladi.** Bepul Render 15 daqiqadan keyin uxlaydi, uyg'onishi 1 daqiqacha.
- **Montaj sekin yoki to'xtab qoladi.** Bepul tarifda 0.1 CPU va 512 MB xotira bor. `render.yaml` da `plan: standard` qiling. 4K o'rniga 1080p yuboring.
- **"Gemini modeli topilmadi".** `GEMINI_MODEL` ga https://ai.google.dev/gemini-api/docs/models dagi yangi Flash modelini yozing.

## Tuzilishi

- `src/bot.js` – buyruqlar va tugmalar
- `src/worker.js` – navbat: tahlil → montaj → joylash
- `src/source.js` – Telegram va YouTube'dan yuklash
- `src/video.js` – ffmpeg montaj va subtitr
- `src/ai.js` – Gemini: lavha tanlash, subtitr, post matni
- `src/instagram.js` – Reels joylash, tokenni yangilash
- `src/upload.js` – katta fayl yuklash sahifasi
- `src/db.js`, `src/config.js`, `src/run.js`, `src/index.js` – baza, sozlama, yordamchi, server
