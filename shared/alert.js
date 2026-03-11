// shared/alert.js — Telegram alert sender
// CommonJS only
// Uses direct HTTPS to avoid circular deps with bot libraries

const https = require('https');

/**
 * Send an alert message to the configured Telegram chat.
 * Silently fails if TELEGRAM_BOT_TOKEN is not set.
 */
async function sendAlert(message) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_ALLOWED_CHAT_ID;

  if (!token || !chatId) {
    // Silently skip — no Telegram config
    return;
  }

  try {
    const payload = JSON.stringify({
      chat_id: chatId,
      text: message,
      parse_mode: 'HTML',
    });

    const options = {
      hostname: 'api.telegram.org',
      port: 443,
      path: `/bot${token}/sendMessage`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
    };

    await new Promise((resolve, reject) => {
      const req = https.request(options, (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(body);
          } else {
            reject(new Error(`Telegram API ${res.statusCode}: ${body}`));
          }
        });
      });

      req.on('error', (err) => reject(err));
      req.write(payload);
      req.end();
    });
  } catch (err) {
    // Log but do not throw — alerts should never crash the caller
    console.error('[alert] sendAlert failed:', err.message);
  }
}

module.exports = { sendAlert };
