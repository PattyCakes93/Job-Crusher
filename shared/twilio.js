// shared/twilio.js — Twilio client + helpers
// CommonJS only

const twilio = require('twilio');
const logger = require('./logger');
const { sendAlert } = require('./alert');

const twilioClient = twilio(
  process.env.TWILIO_ACCOUNT_SID,
  process.env.TWILIO_AUTH_TOKEN
);

/**
 * Ensure phone number is in E.164 format (+1XXXXXXXXXX).
 */
function formatPhone(phone) {
  if (!phone) return '';
  // Strip everything except digits and leading +
  let cleaned = phone.replace(/[^\d+]/g, '');
  // If it doesn't start with +, assume US and prepend +1
  if (!cleaned.startsWith('+')) {
    // If it starts with 1 and is 11 digits, just add +
    if (cleaned.startsWith('1') && cleaned.length === 11) {
      cleaned = '+' + cleaned;
    } else if (cleaned.length === 10) {
      cleaned = '+1' + cleaned;
    } else {
      cleaned = '+' + cleaned;
    }
  }
  return cleaned;
}

/**
 * Send an SMS from the configured Twilio number.
 * Returns the message SID.
 */
async function sendSMS(to, body) {
  try {
    const formattedTo = formatPhone(to);
    logger.log('twilio', `Sending SMS to ${formattedTo}`, {
      bodyLength: body.length,
    });

    const message = await twilioClient.messages.create({
      body,
      from: process.env.TWILIO_PHONE_NUMBER,
      to: formattedTo,
    });

    logger.log('twilio', `SMS sent: ${message.sid}`);
    return message.sid;
  } catch (err) {
    console.error('[twilio] sendSMS error:', err.message);
    logger.error('twilio', 'sendSMS failed', { error: err.message, to });
    await sendAlert(`[Twilio] SMS failed to ${to}: ${err.message}`);
    throw err;
  }
}

/**
 * Make an outbound call using a TwiML URL.
 * Returns the call SID.
 */
async function makeCall(to, twimlUrl) {
  try {
    const formattedTo = formatPhone(to);
    logger.log('twilio', `Making call to ${formattedTo}`, { twimlUrl });

    const call = await twilioClient.calls.create({
      url: twimlUrl,
      from: process.env.TWILIO_PHONE_NUMBER,
      to: formattedTo,
    });

    logger.log('twilio', `Call initiated: ${call.sid}`);
    return call.sid;
  } catch (err) {
    console.error('[twilio] makeCall error:', err.message);
    logger.error('twilio', 'makeCall failed', { error: err.message, to });
    await sendAlert(`[Twilio] Call failed to ${to}: ${err.message}`);
    throw err;
  }
}

module.exports = { twilioClient, sendSMS, makeCall, formatPhone };
