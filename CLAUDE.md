# LaunchPad — AI Career Platform for College Students

## What This Is
LaunchPad is an automated career acceleration SaaS for US college students. This codebase is the VPS-hosted AI brain that runs all automation. You (Claude Code) are building and maintaining it.

---

## Stack — Memorize This

| Layer | Tool | Purpose |
|---|---|---|
| AI brain | `@anthropic-ai/sdk` claude-sonnet-4-5 | All content generation, decisions |
| Actions | `@composio/core` | Email, social posting, Sheets/Drive, TTS |
| Database | Google Sheets + Google Drive | All data storage (no Supabase yet) |
| Scheduler | `node-cron` | All automation timing |
| Calls/SMS | `twilio` | Outbound voice calls + SMS only |
| Payments | `stripe` | Webhook → onboarding trigger |
| Control | `node-telegram-bot-api` | Admin bot on your phone |
| Process | PM2 | Keeps everything alive 24/7 |
| Images | FAL.ai (direct HTTP) | Social media image generation |

**No n8n. No Supabase (yet). No Buffer. No Resend. Composio handles email, social, and Google.**

---

## Architecture Pattern

```
cron fires
  → read data from Google Sheets (via shared/db.js)
  → claude.messages.create() generates content or decision
  → composio.tools.execute() takes the action (email / post / TTS)
  → write result back to Google Sheets (via shared/db.js)
  → log to console + logs/brain.log
```

---

## Project Structure

```
/root/Job Crusher/
├── CLAUDE.md                     ← this file
├── .env                          ← all secrets (never commit)
├── package.json
├── ecosystem.config.js           ← PM2 config
├── agents/
│   ├── onboard-agent.js          ← fired by Stripe webhook
│   ├── wakeup-agent.js           ← cron every minute
│   ├── checkin-agent.js          ← cron Sunday 6PM + Monday 8AM
│   ├── content-agent.js          ← cron Monday 8AM
│   ├── social-post-agent.js      ← cron every 30 min
│   └── churn-agent.js            ← cron every 6 hours
├── shared/
│   ├── db.js                     ← Google Sheets/Drive abstraction (KEY FILE)
│   ├── claude.js                 ← Anthropic client
│   ├── composio.js               ← Composio client + execute wrapper
│   ├── twilio.js                 ← Twilio client (calls + SMS only)
│   ├── prompts.js                ← all Claude prompt builders
│   ├── alert.js                  ← Telegram error alerts
│   ├── logger.js                 ← console + file logging
│   └── env-check.js              ← validates all env vars on startup
├── server/
│   └── webhook-server.js         ← Express port 3001
├── telegram-bot/
│   └── bot.js                    ← admin control bot
└── logs/
```

---

## Coding Rules — Always Follow These

1. **`require()` not `import/export`** — CommonJS throughout, no ES modules
2. **Every async function gets try/catch** — catch logs to console.error AND calls sendAlert()
3. **No hardcoded secrets** — always `process.env.VARIABLE_NAME`
4. **Require env-check at top of every agent** — `require('../shared/env-check')`
5. **All Claude SDK calls request JSON** — system prompt says "Respond ONLY with valid JSON, no markdown"
6. **Parse Claude responses safely** — wrap JSON.parse in try/catch, retry once if it fails
7. **All data reads/writes go through shared/db.js** — never call Composio Sheets directly from agents
8. **Log every agent run** — start timestamp, number of users processed, duration in ms
9. **Write queue for Sheets** — db.js serializes all writes to prevent race conditions
10. **Comments in plain English** — explain what each function does, not just what the code says

---

## Environment Variables

```
# Anthropic
ANTHROPIC_API_KEY=

# Composio
COMPOSIO_API_KEY=
COMPOSIO_USER_GAPPS=launchpad-google    # userId for Gmail + Sheets + Drive
COMPOSIO_USER_BRAND=launchpad-brand     # userId for Twitter/LinkedIn/Instagram/Reddit

# Google (IDs from URLs)
SHEETS_DB_ID=                           # spreadsheet ID from URL
DRIVE_ROOT_ID=                          # root LaunchPad folder ID

# Twilio
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TWILIO_PHONE_NUMBER=                    # E.164 format: +1XXXXXXXXXX

# ElevenLabs (via Composio)
ELEVENLABS_VOICE_ID=21m00Tcm4TlvDq8ikWAM

# FAL.ai (direct HTTP)
FAL_API_KEY=

# Stripe
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=

# Telegram
TELEGRAM_BOT_TOKEN=
TELEGRAM_ALLOWED_CHAT_ID=

# Server
BASE_URL=                               # public VPS URL for Twilio audio files
VPS_API_URL=                            # same, used by Next.js dashboard
```

---

## Google Sheets Schema

One spreadsheet: **"LaunchPad DB"**. One tab per table. Row 1 = headers always.

| Tab | Columns |
|---|---|
| `users` | id, email, name, phone, tier, major, target_role, university, grad_year, linkedin_url, streak_days, wakeup_time, wakeup_enabled, created_at, stripe_customer_id |
| `resumes` | id, user_id, version, job_title, ats_score, drive_file_id, drive_url, created_at |
| `linkedin_content` | id, user_id, overall_score, headline_grade, summary_grade, rewritten_headline, rewritten_summary, created_at |
| `job_tracker` | id, user_id, company, role, status, applied_at, follow_up_date, notes |
| `wakeup_log` | id, user_id, call_sid, scheduled_at, called_at, outcome, snooze_count, streak_before, streak_after |
| `content_queue` | id, platform, content_text, image_url, scheduled_at, posted, posted_at |
| `checkin_log` | id, user_id, sent_at, message_sent, reply_received, replied_at, apps_this_week |
| `churn_signals` | id, user_id, signal_type, detected_at, action_taken |

Google Drive structure:
```
LaunchPad/                    ← DRIVE_ROOT_ID points here
  resumes/{userId}/           ← résumé JSON + PDF files
  audits/{userId}/            ← LinkedIn audit JSON files
```

---

## Composio Tool Names

Use these exact strings in `composio.tools.execute()`:

| Toolkit | Tool Name | What It Does |
|---|---|---|
| Gmail | `GMAIL_SEND_EMAIL` | Send email. Params: to, subject, body |
| Google Sheets | `GOOGLESHEETS_GET_SPREADSHEET_DATA` | Read a sheet tab. Params: spreadsheet_id, range |
| Google Sheets | `GOOGLESHEETS_BATCH_UPDATE` | Write/update rows. Params: spreadsheet_id, requests |
| Google Drive | `GOOGLEDRIVE_UPLOAD_FILE` | Upload file. Params: file_path, file_name, parent_folder_id |
| Google Drive | `GOOGLEDRIVE_CREATE_FOLDER` | Create folder. Params: folder_name, parent_folder_id |
| Twitter | `TWITTER_CREATE_TWEET` | Post tweet. Params: text |
| LinkedIn | `LINKEDIN_CREATE_POST` | Post to page. Params: text, visibility:'PUBLIC' |
| Instagram | `INSTAGRAM_CREATE_PHOTO_POST` | Post photo. Params: image_url, caption |
| Reddit | `REDDIT_CREATE_POST` | Post to subreddit. Params: subreddit, title, text |
| ElevenLabs | `ELEVENLABS_TEXT_TO_SPEECH` | TTS audio. Params: text, voice_id, model_id |

> If a tool call returns "tool not found", run `composio.tools.get(userId, { toolkits: ['GMAIL'] })` and log the tool names to find the current name.

---

## shared/db.js — The Key File

This is the database abstraction layer. **Every agent uses this. Never call Composio Sheets directly from agents.**

Must export:
- `readSheet(tabName)` → array of objects (headers as keys)
- `appendRow(tabName, rowObject)` → writes new row
- `updateRow(tabName, rowNumber, updates)` → updates specific row
- `findRow(tabName, field, value)` → returns `{ row, rowNumber }` or null
- `findRows(tabName, field, value)` → returns array of matches
- `uploadFile(localPath, fileName, parentFolderId)` → returns `{ file_id, file_url }`
- `createFolder(folderName, parentFolderId)` → returns folder_id

**Write queue:** appendRow and updateRow must be serialized to prevent concurrent write corruption. Use a Promise chain:
```js
let writeQueue = Promise.resolve();
function queueWrite(fn) { writeQueue = writeQueue.then(fn); return writeQueue; }
```
Wrap all write operations in `queueWrite()`.

**Why this exists:** When we migrate to Supabase (at ~300-500 users), we rewrite only this file. All agents stay identical.

---

## Service Tiers

| Tier | Price | Key Features |
|---|---|---|
| Basic | $9/mo | LinkedIn audit, résumé builder (3 templates), job tracker |
| Premium | $24/mo | Everything + wake-up calls 3x/week, weekly SMS check-in, ATS optimizer |
| Concierge | $79/mo | Everything + daily wake-up calls, bi-weekly coaching, human résumé review |

---

## Agents — What Each One Does

### agents/onboard-agent.js
Triggered by Stripe `checkout.session.completed` webhook.

1. Load user from Sheets (`users` tab)
2. Claude SDK → generate résumé JSON → upload to Drive → append to `resumes` tab
3. Claude SDK → generate LinkedIn audit JSON → upload to Drive → append to `linkedin_content` tab
4. Composio `GMAIL_SEND_EMAIL` → welcome email with résumé summary + LinkedIn score
5. If Premium/Concierge: enable wakeup in Sheets, send welcome SMS via Twilio

### agents/wakeup-agent.js
Cron: every minute `* * * * *`

1. Read `users` tab — filter where `wakeup_enabled=TRUE`, `wakeup_time = current HH:MM`
2. Cross-check `wakeup_log` — skip users already called today
3. For each due user:
   - Claude SDK → personalized 20-second wake-up script
   - Composio `ELEVENLABS_TEXT_TO_SPEECH` → MP3 → save to `/var/www/html/audio/`
   - Twilio outbound call → plays audio → `<Gather>` keypress
   - Append to `wakeup_log`
4. Clean up audio files older than 24 hours

### agents/checkin-agent.js
- Cron Sunday 6PM: SMS check-in via Twilio for Premium/Concierge
- Cron Monday 8AM: weekly digest email via Composio `GMAIL_SEND_EMAIL`
- Inbound SMS replies handled by `/webhook/sms-reply` in webhook-server.js

### agents/content-agent.js
Cron: Monday 8AM `0 8 * * 1`

1. Claude SDK → JSON array of 7 posts (2 Twitter, 2 LinkedIn, 1 Instagram, 1 Reddit, 1 reel)
2. FAL.ai direct HTTP → image for visual posts
3. Append all to `content_queue` tab with `posted=FALSE`

### agents/social-post-agent.js
Cron: every 30 minutes `*/30 * * * *`

1. Read `content_queue` — filter `posted=FALSE` and `scheduled_at <= NOW()`, take 5
2. Post each via Composio (Twitter / LinkedIn / Instagram / Reddit)
3. Update row: `posted=TRUE`, `posted_at=NOW()`

### agents/churn-agent.js
Cron: every 6 hours `0 */6 * * *`

Detects 4 signals:
- `cold` — no activity in 5+ days
- `low_apps` — fewer than 2 job applications this week (Premium/Concierge)
- `streak_broken` — streak_days dropped to 0 today
- `upgrade_ready` — Basic user, 30+ days old, used all 3 résumé slots

For each: Claude SDK writes message → send via Composio Gmail or Twilio SMS → log to `churn_signals`

Also detects wins: `job_tracker.status = 'offer'` updated today → congrats email + SMS + referral code

---

## telegram-bot/bot.js — Admin Commands

Security: check `chat.id === parseInt(TELEGRAM_ALLOWED_CHAT_ID)` on every message.

| Command | What It Does |
|---|---|
| `/start` or `/status` | Live stats: users, queue, last wakeup outcomes, uptime |
| `/users [tier]` | List up to 20 users from Sheets |
| `/sheet [tab] [n]` | Show last N rows from any Sheet tab |
| `/run [agent]` | Manually trigger any agent |
| `/post [platform] [text]` | Immediately post via Composio (bypasses queue) |
| `/ask [question]` | Ask Claude about platform health with live stats as context |
| `/logs [n]` | Show last N lines of logs/brain.log |
| `/queue` | Show next 10 content_queue items |

---

## server/webhook-server.js — Routes

Express on port 3001.

| Route | Trigger | What It Does |
|---|---|---|
| `POST /webhook/stripe` | Stripe payment | Verify sig → create user in Sheets → fire onboard agent |
| `POST /webhook/call-response` | Twilio keypress | Update wakeup_log, handle snooze/streak |
| `POST /webhook/sms-reply` | Twilio inbound SMS | Match to checkin_log, Claude reply, send via Twilio |
| `POST /api/generate-resume` | Next.js dashboard | Run résumé agent for a specific user |
| `GET /health` | Monitoring | Status check including Sheets ping |

---

## Build Order — Work Through Phases In Sequence

**Before writing any code:**
- [ ] Create "LaunchPad DB" Google Spreadsheet with all 8 tabs + header rows
- [ ] Create "LaunchPad" folder in Google Drive
- [ ] Copy SHEETS_DB_ID and DRIVE_ROOT_ID into .env
- [ ] Connect all Composio toolkits in app.composio.dev

**Phase 0 — Scaffold**
Create: all directories, package.json (dependencies listed above), ecosystem.config.js, shared/env-check.js, shared/logger.js, shared/claude.js, shared/composio.js, shared/twilio.js, shared/prompts.js, shared/alert.js, **shared/db.js** (full implementation with write queue), .env.template

**Phase 1 — Onboarding**
Create: server/webhook-server.js (all routes), agents/onboard-agent.js

**Phase 2 — Wake-Up Calls**
Create: agents/wakeup-agent.js

**Phase 3 — Check-In**
Create: agents/checkin-agent.js (update webhook-server.js for SMS reply route)

**Phase 4 — Social Content**
Create: agents/content-agent.js, agents/social-post-agent.js

**Phase 5 — Churn Monitor**
Create: agents/churn-agent.js

**Phase 6 — Telegram Bot**
Create: telegram-bot/bot.js

**Phase 7 — Production**
Create: scripts/nginx.conf, scripts/deploy.sh. Update all agents with --test flag for connection verification.

---

## Migration to Supabase (When Ready)

When you hit ~300-500 users or Sheet reads feel slow:
1. `npm install @supabase/supabase-js`
2. Add `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` to .env
3. Create Postgres tables with same column names as Sheet headers
4. Run one-time migration script: read each Sheet tab → insert into Postgres
5. Rewrite internals of `shared/db.js` only — swap Composio Sheets calls for Supabase client calls
6. Export function signatures stay identical → all agents work unchanged

---

## Common Errors & Fixes

| Error | Fix |
|---|---|
| Composio "not authenticated" | Toolkit not connected in dashboard for that userId. Go to app.composio.dev and connect. |
| Composio "tool not found" | Tool name changed. Run `composio.tools.get()` and log names to find current one. |
| Google Sheets concurrent write | Write queue in db.js fixes this. If you see corrupted rows, verify queueWrite() wraps all writes. |
| Claude response not JSON | Add retry: if JSON.parse fails, call Claude again with "You must respond with ONLY valid JSON." |
| Twilio "invalid phone" | Format must be E.164 (+1XXXXXXXXXX). Add formatter to twilio.js. |
| PM2 crash loop | `pm2 logs [name] --lines 50` → paste to me and say "fix this crash" |
| Audio file not playing | Check Nginx is serving /audio/ path. Check BASE_URL in .env matches actual VPS URL. |
