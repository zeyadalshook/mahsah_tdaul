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
3. افتح **`http://127.0.0.1:3000/`** (مركز القيادة المبسّط الافتراضي ذو الشاشات الأربع: `/`، `/strategies`، `/execution`، `/lab`، مع رابط `/classic` للمحطة الكلاسيكية و`/paper` للمحفظة الكاملة)، أدخل `PAPER_OPERATOR_TOKEN`، ثم اضغط **«تشغيل / استئناف الورقي»**. تبدأ بالتوازي كل من `paper_trial_v9` و`paper_trial_v10` و`paper_trial_v11` و`paper_trial_v12` مع **لوحة بوابات الجاهزية (`GET /api/execution/gates`)** والرسوم الحية وفحص الصحة الكامل `GET /api/health/full` والنسخ الاحتياطي الآلي ومراقب `SRE Watchdog`.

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
  TESTNET_AUTO_BRIDGE=true
  # اختر مصدر إشارات Testnet: paper | v9 | v10Cons | v10Bal
  TESTNET_BRIDGE_ENGINE=v10Bal
  TESTNET_MAX_SLIPPAGE_ALERT_BPS=100
  # ملخص يومي تلقائي عبر Telegram (مرة واحدة لكل يوم UTC)
  TELEGRAM_DAILY_DIGEST=true
  BINANCE_TESTNET_API_KEY=<مفتاح_تيستنت_فقط>
  BINANCE_TESTNET_API_SECRET=<سر_تيستنت_فقط>
  ```
- عند تفعيل `TESTNET_AUTO_BRIDGE=true` يُمرَّر كل تنفيذ `BUY/SELL` ملتزم من المحرك المختار في `TESTNET_BRIDGE_ENGINE` (`paper` أو `v9` أو `v10Cons` أو `v10Bal`) تلقائياً إلى `Binance Spot Testnet` عبر [`PaperToTestnetBridge`](server/execution/paperTestnetBridge.ts) بعد تقريب الكمية والأسعار حسب فلاتر البورصة (`LOT_SIZE`، `STEP_SIZE`، `PRICE_FILTER`، `MIN_NOTIONAL`)، مع تسجيل الانزلاق والفجوة الفورية في جدول `testnet_drift_v1`.
- المسارات المتاحة (كلها مقفلة برمز المشغّل):
  - `GET /api/execution/digest/preview` لمعاينة الملخص اليومي العربي (`V9` مقابل `V10` وحالة `Testnet Drift`).
  - `POST /api/execution/testnet/sync-filters` لمزامنة فلاتر `exchangeInfo` من `testnet.binance.vision`.
  - `GET /api/execution/testnet/drift` لمراجعة ملخص الانزلاق الفعلي (`avgSlippageBps`, `maxAbsSlippageBps`, `totalDriftUsdt`).
  - `POST /api/execution/testnet/reconcile` للمطابقة الدورية للأرصدة والأوامر المعلّقة (توقف الدخول تلقائياً عند أي فرق يتجاوز `1%`).
- جميع أوامر الشراء تتطلب `clientOrderId` (لمنع التكرار)، وترفق تلقائياً أمر وقف خسارة حقيقي `STOP_LOSS_LIMIT` في Testnet. ولا يؤدي أي فشل في Testnet إلى تعطيل أو التراجع عن خروج وقائي في `PaperEngine`.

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
