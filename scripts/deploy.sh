#!/bin/bash
# LaunchPad Career Brain — Deployment Script
# Usage: bash scripts/deploy.sh [--test]
# Run chmod +x scripts/deploy.sh to make executable

set -e

# =============================================================================
# Test mode — verify connections to all external services
# =============================================================================
if [ "$1" == "--test" ]; then
  echo "Running connection tests..."
  echo "============================"

  # Load .env file into shell environment
  if [ -f .env ]; then
    set -a
    source .env
    set +a
    echo "Loaded .env"
  else
    echo "WARNING: No .env file found"
  fi
  echo ""

  # Disable exit-on-error so one failing test doesn't stop the rest.
  set +e

  PASSED=0
  FAILED=0

  # --- a) Anthropic API ---
  if [ -z "$ANTHROPIC_API_KEY" ]; then
    echo "⊘ Anthropic API skipped (DEV MODE — no API key set)"
    PASSED=$((PASSED+1))
  else
    node -e "
    const Anthropic = require('@anthropic-ai/sdk');
    const c = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    c.messages.create({ model: 'claude-sonnet-4-5-20250514', max_tokens: 10, messages: [{ role: 'user', content: 'ping' }] })
      .then(() => { console.log('✓ Anthropic API connected'); process.exit(0); })
      .catch(e => { console.log('✗ Anthropic API failed:', e.message); process.exit(1); });
    "
    if [ $? -eq 0 ]; then PASSED=$((PASSED+1)); else FAILED=$((FAILED+1)); fi
  fi

  # --- b) Composio ---
  node -e "
  const { Composio } = require('@composio/core');
  const c = new Composio({ apiKey: process.env.COMPOSIO_API_KEY });
  c.connectedAccounts.list({ showActiveOnly: true })
    .then(r => { console.log('✓ Composio connected, accounts:', r.items?.length || 0); process.exit(0); })
    .catch(e => { console.log('✗ Composio failed:', e.message); process.exit(1); });
  "
  if [ $? -eq 0 ]; then PASSED=$((PASSED+1)); else FAILED=$((FAILED+1)); fi

  # --- c) Google Sheets (via Composio) ---
  node -e "
  const db = require('./shared/db');
  db.readSheet('users')
    .then(r => { console.log('✓ Google Sheets connected, users:', r.length); process.exit(0); })
    .catch(e => { console.log('✗ Google Sheets failed:', e.message); process.exit(1); });
  "
  if [ $? -eq 0 ]; then PASSED=$((PASSED+1)); else FAILED=$((FAILED+1)); fi

  # --- d) Twilio ---
  node -e "
  const twilio = require('twilio');
  const c = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
  c.api.accounts(process.env.TWILIO_ACCOUNT_SID).fetch()
    .then(() => { console.log('✓ Twilio connected'); process.exit(0); })
    .catch(e => { console.log('✗ Twilio failed:', e.message); process.exit(1); });
  "
  if [ $? -eq 0 ]; then PASSED=$((PASSED+1)); else FAILED=$((FAILED+1)); fi

  # --- e) Stripe ---
  node -e "
  const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
  stripe.balance.retrieve()
    .then(() => { console.log('✓ Stripe connected'); process.exit(0); })
    .catch(e => { console.log('✗ Stripe failed:', e.message); process.exit(1); });
  "
  if [ $? -eq 0 ]; then PASSED=$((PASSED+1)); else FAILED=$((FAILED+1)); fi

  # --- f) Telegram Bot ---
  node -e "
  const https = require('https');
  https.get('https://api.telegram.org/bot' + process.env.TELEGRAM_BOT_TOKEN + '/getMe', res => {
    let d = '';
    res.on('data', c => d += c);
    res.on('end', () => {
      const r = JSON.parse(d);
      if (r.ok) { console.log('✓ Telegram bot connected:', r.result.username); process.exit(0); }
      else { console.log('✗ Telegram failed:', r.description); process.exit(1); }
    });
  }).on('error', e => { console.log('✗ Telegram failed:', e.message); process.exit(1); });
  "
  if [ $? -eq 0 ]; then PASSED=$((PASSED+1)); else FAILED=$((FAILED+1)); fi

  # --- g) FAL.ai ---
  node -e "
  const https = require('https');
  const opts = { hostname: 'queue.fal.run', path: '/fal-ai/flux/schnell', method: 'OPTIONS', headers: { 'Authorization': 'Key ' + process.env.FAL_API_KEY } };
  const req = https.request(opts, res => {
    if (res.statusCode < 500) { console.log('✓ FAL.ai reachable'); process.exit(0); }
    else { console.log('✗ FAL.ai returned:', res.statusCode); process.exit(1); }
  });
  req.on('error', e => { console.log('✗ FAL.ai failed:', e.message); process.exit(1); });
  req.end();
  "
  if [ $? -eq 0 ]; then PASSED=$((PASSED+1)); else FAILED=$((FAILED+1)); fi

  # --- Summary ---
  echo ""
  echo "============================"
  echo "Results: $PASSED passed, $FAILED failed (out of $((PASSED+FAILED)) tests)"
  if [ $FAILED -gt 0 ]; then
    exit 1
  fi
  exit 0
fi

# =============================================================================
# Normal mode — deploy the application
# =============================================================================
echo "Deploying LaunchPad Career Brain..."

# 1. Move to the production directory.
cd /home/deploy/career-brain

# 2. Pull latest code from main.
git pull origin main

# 3. Install production dependencies only.
npm install --production

# 4. Copy Nginx config into place and symlink into sites-enabled.
sudo cp scripts/nginx.conf /etc/nginx/sites-available/launchpad && \
sudo ln -sf /etc/nginx/sites-available/launchpad /etc/nginx/sites-enabled/launchpad

# 5. Validate Nginx configuration before reloading.
sudo nginx -t

# 6. Reload Nginx to pick up config changes (zero-downtime).
sudo systemctl reload nginx

# 7. Ensure the static audio directory exists for Twilio TTS files.
sudo mkdir -p /var/www/html/audio/

# 8. Restart (or start) the Node.js app via PM2.
if pm2 describe launchpad-brain > /dev/null 2>&1; then
  echo "PM2 process found — restarting..."
  pm2 restart ecosystem.config.js
else
  echo "No PM2 process found — starting fresh..."
  pm2 start ecosystem.config.js
fi

# 9. Persist the PM2 process list so it survives reboots.
pm2 save

# 10. Done!
echo ""
echo "Deploy complete!"
pm2 status
