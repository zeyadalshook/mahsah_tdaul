# دليل التشغيل والإطلاق الآمن (`v9-hardening-and-launch`)

> **تنبيه إلزامي:** تبقى المنصة في وضع **التحليل والتداول الورقي (`DRY_RUN=true`)**. لا يجيز هذا الدليل تفعيل التداول الحقيقي بأموال فعلية أو ربط مفاتيح سحب.

---

## 1. بدء الرصد الورقي الحي (`paper_trial_v9`) محلياً أو على VPS 24/7

### أ) التشغيل المحلي (Windows / Linux)
1. أنشئ ملف `.env` من `.env.example` وولّد رمز مشغّل عشوائي:
   ```sh
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
   ضعه في `PAPER_OPERATOR_TOKEN` داخل `.env` (لا تضعه في Git أو `VITE_*`).
2. ابنِ وشغّل الخادم (يستمع افتراضياً على `127.0.0.1:3000` فقط):
   ```sh
   npm run build
   NODE_ENV=production npm start
   ```
3. افتح `http://127.0.0.1:3000/paper`، أدخل `PAPER_OPERATOR_TOKEN`، ثم اضغط **«بدء التداول الورقي»**. تبدأ المحافظ الـ 12 (`fixed` و`V1–V9` و`V6+trend` و`V9 بحماية الثلث`) من الصفر داخل `data/trading_platform.db` (`paper_trial_v9`).

### ب) التشغيل المستمر 24/7 عبر Docker (VPS)
```sh
docker compose up -d --build
```
- يستخدم `TZ=UTC` وقرصاً دائماً `./data:/app/data` وإعادة تشغيل تلقائية `unless-stopped` وفحص صحة `/api/health/sources`.
- يربط المنفذ على `127.0.0.1:3000` فقط؛ لا تعرضه للإنترنت العام إلا خلف Reverse Proxy مع HTTPS (`Nginx` / `Caddy` / `Cloudflare`).

### ج) النسخ الاحتياطي الآمن لقاعدة SQLite
لا تنسخ ملف `.db` مباشرةً أثناء التشغيل. شغّل يومياً (عبر cron أو Task Scheduler):
```sh
npx tsx scripts/backupSqlite.ts
```
يستخدم `VACUUM INTO` ويتحقق من سلامة النسخة بـ `PRAGMA integrity_check` ويحذف النسخ الأقدم من 14 يوماً.

---

## 2. تفعيل تحكّم وتنبيهات Telegram (اختياري)

1. اضبط في `.env`:
   - `TELEGRAM_BOT_TOKEN` و`TELEGRAM_CHAT_ID` (للإشعارات الصادرة).
   - `TELEGRAM_OPERATOR_ID` (معرّف حسابك الرقمي الخاص فقط).
   - `TELEGRAM_WEBHOOK_SECRET` (سر عشوائي مستقل بطول 64 hex عبر `crypto.randomBytes(32).toString('hex')`).
2. سجّل Webhook عبر HTTPS إلى `/api/execution/telegram/webhook` مع `secret_token` المطابق لـ `TELEGRAM_WEBHOOK_SECRET`.
3. الأوامر المدعومة في المحادثة الخاصة فقط: `/status`، `/heartbeat` (لتجديد مهلة الـ 24 ساعة دون استئناف التداول بعد الإيقاف)، `/halt` (إيقاف فوري للدخول).

---

## 3. تفعيل اختبار `Binance Spot Testnet` (اختياري — شبكة اختبار فقط)

- المسارات محمية بـ `PAPER_OPERATOR_TOKEN` ومقفلة برمجياً على **`https://testnet.binance.vision`** حصراً (ترفض أي مضيف Mainnet).
- لتفعيلها:
  ```env
  DRY_RUN=true
  TESTNET_ENABLED=true
  BINANCE_TESTNET_API_KEY=<مفتاح_تيستنت_فقط>
  BINANCE_TESTNET_API_SECRET=<سر_تيستنت_فقط>
  ```
- جميع أوامر الشراء تتطلب `clientOrderId` (لمنع التكرار)، وترفق تلقائياً أمر وقف خسارة حقيقي `STOP_LOSS_LIMIT` في Testnet. شغّل المطابقة الدورية عبر:
  `POST /api/execution/testnet/reconcile` (توقف الدخول تلقائياً عند أي فرق أرصدة يتجاوز `1%`).

---

## 4. بوابات الانتقال من الورقي إلى `Testnet` إلى أي قرار مستقبلي

1. **الورقي الحي (`paper_trial_v9`) → Testnet:**
   - استمرار الرصد المجمّد **3–6 أشهر على الأقل** (يفضّل 6–12 شهراً أو **≥ 100 صفقة مغلقة**).
   - تحقيق صافي موجب بعد الرسوم والانزلاق (`LOCO Net PnL > 0` دون اعتماد على عملة واحدة) ومعامل ربحية `PF ≥ 1.30`.
2. **Testnet → أي دراسة لتداول حقيقي:**
   - اجتياز اختبارات انقطاع الشبكة، التنفيذ الجزئي، إعادة التشغيل، ومطابقة `drift <= 1%` لمدة لا تقل عن شهر كامل على Testnet.
   - عدم وجود أوامر مكررة أو فشل في وضع وقف الخسارة داخل البورصة.
3. **إدخال النظام للسوق (`SaaS`):**
   - أطلقه أولاً كمنتج **تحليل + تنبيهات + محفظة ورقية (Non-Custodial)** باستخدام `supabase/migrations/001_saas_schema.sql` مع `AUTH_MODE=supabase` و`NODE_ENV=production` و`ALLOWED_ORIGINS` مقيّد بنطاقك فقط.
   - لا تدمج مفاتيح تداول حقيقية للعملاء دون مراجعة قانونية/ترخيص مالي.
