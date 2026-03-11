#!/usr/bin/env node
// scripts/setup-sheets.js — Creates all 8 tabs with header rows in the LaunchPad DB spreadsheet
// Usage: node scripts/setup-sheets.js
// Requires: COMPOSIO_API_KEY, COMPOSIO_USER_GAPPS, SHEETS_DB_ID in .env

const https = require('https');

// Load .env manually (no dotenv dependency)
const fs = require('fs');
const path = require('path');
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf-8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.substring(0, eqIdx);
    const val = trimmed.substring(eqIdx + 1);
    if (!process.env[key]) process.env[key] = val;
  }
}

const API_KEY = process.env.COMPOSIO_API_KEY;
const ENTITY_ID = process.env.COMPOSIO_USER_GAPPS;
const SHEETS_DB_ID = process.env.SHEETS_DB_ID;

// All 8 tabs and their header columns
const TABS = {
  users: ['id', 'email', 'name', 'phone', 'tier', 'major', 'target_role', 'university', 'grad_year', 'linkedin_url', 'streak_days', 'wakeup_time', 'wakeup_enabled', 'created_at', 'stripe_customer_id'],
  resumes: ['id', 'user_id', 'version', 'job_title', 'ats_score', 'drive_file_id', 'drive_url', 'created_at'],
  linkedin_content: ['id', 'user_id', 'overall_score', 'headline_grade', 'summary_grade', 'rewritten_headline', 'rewritten_summary', 'created_at'],
  job_tracker: ['id', 'user_id', 'company', 'role', 'status', 'applied_at', 'follow_up_date', 'notes'],
  wakeup_log: ['id', 'user_id', 'call_sid', 'scheduled_at', 'called_at', 'outcome', 'snooze_count', 'streak_before', 'streak_after'],
  content_queue: ['id', 'platform', 'content_text', 'image_url', 'scheduled_at', 'posted', 'posted_at'],
  checkin_log: ['id', 'user_id', 'sent_at', 'message_sent', 'reply_received', 'replied_at', 'apps_this_week'],
  churn_signals: ['id', 'user_id', 'signal_type', 'detected_at', 'action_taken'],
};

// Direct HTTP call to Composio API
function composioExecute(toolSlug, args) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({
      arguments: args,
      entity_id: ENTITY_ID,
    });
    const opts = {
      hostname: 'backend.composio.dev',
      path: `/api/v3/tools/execute/${toolSlug}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': API_KEY,
        'Content-Length': Buffer.byteLength(payload),
      },
    };
    const req = https.request(opts, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          if (res.statusCode >= 400) {
            reject(new Error(parsed.error?.message || `HTTP ${res.statusCode}`));
          } else {
            resolve(parsed.data || parsed);
          }
        } catch (e) {
          reject(new Error(`Parse error: ${body.substring(0, 200)}`));
        }
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function setup() {
  if (!API_KEY) { console.error('ERROR: COMPOSIO_API_KEY not set'); process.exit(1); }
  if (!ENTITY_ID) { console.error('ERROR: COMPOSIO_USER_GAPPS not set'); process.exit(1); }
  if (!SHEETS_DB_ID) {
    console.error('ERROR: SHEETS_DB_ID not set in .env');
    console.error('1. Create a Google Spreadsheet called "LaunchPad DB"');
    console.error('2. Copy the ID from the URL');
    console.error('3. Paste it as SHEETS_DB_ID in your .env file');
    process.exit(1);
  }

  console.log('Setting up LaunchPad DB spreadsheet...');
  console.log(`Spreadsheet ID: ${SHEETS_DB_ID}`);
  console.log(`Entity ID: ${ENTITY_ID}`);
  console.log('');

  const tabNames = Object.keys(TABS);
  let success = 0;
  let failed = 0;

  for (const tabName of tabNames) {
    const headers = TABS[tabName];

    // Write header row to the tab
    // If the tab doesn't exist yet, we create it by writing headers
    // using the BATCH_UPDATE tool with the tab name in the range
    try {
      console.log(`Writing headers to "${tabName}"...`);

      const lastCol = String.fromCharCode(64 + headers.length > 90 ? 90 : 64 + headers.length);
      const range = `${tabName}!A1`;

      await composioExecute('GOOGLESHEETS_BATCH_UPDATE', {
        spreadsheet_id: SHEETS_DB_ID,
        requests: [
          {
            range: range,
            values: [headers],
          },
        ],
      });

      console.log(`  ✓ "${tabName}" — ${headers.length} headers written`);
      success++;
    } catch (err) {
      console.error(`  ✗ "${tabName}" failed: ${err.message}`);
      failed++;
    }

    // Small delay to avoid rate limiting
    await new Promise(r => setTimeout(r, 500));
  }

  console.log('');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`Setup complete: ${success} tabs ready, ${failed} failed`);

  if (failed > 0) {
    console.log('\nFor failed tabs, create them manually in the spreadsheet first,');
    console.log('then re-run this script. Each tab needs to exist before headers can be written.');
    console.log('\nExpected tabs:');
    for (const tab of Object.keys(TABS)) {
      console.log(`  - ${tab}`);
    }
  }

  console.log('\nTIP: Delete the default "Sheet1" tab in your spreadsheet if present.');
}

setup().catch(err => {
  console.error('Setup failed:', err.message);
  process.exit(1);
});
