// shared/env-check.js — Validates all required env vars on startup
// CommonJS only

const REQUIRED_VARS = [
  'ANTHROPIC_API_KEY',
  'COMPOSIO_API_KEY',
  'COMPOSIO_USER_GAPPS',
  'COMPOSIO_USER_BRAND',
  'SHEETS_DB_ID',
  'DRIVE_ROOT_ID',
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_PHONE_NUMBER',
  'ELEVENLABS_VOICE_ID',
  'FAL_API_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_ALLOWED_CHAT_ID',
  'BASE_URL',
];

// ANTHROPIC_API_KEY is optional — dev mode uses mock responses when not set
const CRITICAL_VARS = [
  'COMPOSIO_API_KEY',
  'SHEETS_DB_ID',
];

function validateEnv() {
  const missing = [];
  const missingCritical = [];

  for (const varName of REQUIRED_VARS) {
    if (!process.env[varName]) {
      missing.push(varName);
      console.error(`[ENV-CHECK] WARNING: Missing env var ${varName}`);

      if (CRITICAL_VARS.includes(varName)) {
        missingCritical.push(varName);
      }
    }
  }

  if (missingCritical.length > 0) {
    throw new Error(
      `[ENV-CHECK] FATAL: Missing critical env vars: ${missingCritical.join(', ')}`
    );
  }

  if (missing.length > 0) {
    console.warn(
      `[ENV-CHECK] ${missing.length} non-critical env var(s) missing: ${missing.join(', ')}`
    );
  } else {
    console.log('[ENV-CHECK] All environment variables present.');
  }

  return { missing, missingCritical };
}

module.exports = { validateEnv, REQUIRED_VARS, CRITICAL_VARS };
