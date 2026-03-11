// server/webhook-server.js — Express server for webhooks and API routes
// CommonJS only — port 3001
//
// Handles:
//   POST /webhook/stripe          — Stripe checkout.session.completed
//   POST /webhook/call-response   — Twilio keypress during wake-up calls
//   POST /webhook/sms-reply       — Inbound SMS from Twilio
//   POST /api/generate-resume     — Trigger resume generation for a user
//   GET  /health                  — Health check with Sheets connectivity

require('../shared/env-check');

const express = require('express');
const crypto = require('crypto');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const cron = require('node-cron');

const db = require('../shared/db');
const { askClaude } = require('../shared/claude');
const { composio, execute } = require('../shared/composio');
const { sendSMS, formatPhone } = require('../shared/twilio');
const logger = require('../shared/logger');
const { sendAlert } = require('../shared/alert');
const { smsReplyPrompt } = require('../shared/prompts');
const wakeupAgent = require('../agents/wakeup-agent');
const checkinAgent = require('../agents/checkin-agent');
const contentAgent = require('../agents/content-agent');
const socialPostAgent = require('../agents/social-post-agent');
const churnAgent = require('../agents/churn-agent');

const app = express();

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------
// express.json() for all routes EXCEPT /webhook/stripe.
// Stripe needs the raw body buffer for signature verification, so we apply
// express.raw() specifically on that route and skip JSON parsing for it.

app.use((req, res, next) => {
  if (req.originalUrl === '/webhook/stripe') {
    // Skip JSON parsing — Stripe route uses express.raw() inline
    next();
  } else {
    express.json()(req, res, next);
  }
});

// Parse URL-encoded bodies (Twilio sends form-encoded POST data)
app.use(express.urlencoded({ extended: true }));

// ---------------------------------------------------------------------------
// POST /webhook/stripe
// ---------------------------------------------------------------------------
// Receives Stripe checkout.session.completed events.
// Verifies the webhook signature, creates a user in the users tab,
// and fires the onboard agent in the background.

app.post(
  '/webhook/stripe',
  express.raw({ type: 'application/json' }),
  async (req, res) => {
    try {
      const sig = req.headers['stripe-signature'];
      let event;

      try {
        event = stripe.webhooks.constructEvent(
          req.body,
          sig,
          process.env.STRIPE_WEBHOOK_SECRET
        );
      } catch (sigErr) {
        console.error('[webhook/stripe] Signature verification failed:', sigErr.message);
        sendAlert(`[Stripe] Webhook signature verification failed: ${sigErr.message}`);
        return res.status(400).json({ error: 'Signature verification failed' });
      }

      logger.log('webhook', `Stripe event received: ${event.type}`, { id: event.id });

      if (event.type === 'checkout.session.completed') {
        const session = event.data.object;

        // Extract customer details from session and metadata
        const email = session.customer_details?.email || session.customer_email || '';
        const name = session.customer_details?.name || '';
        const metadata = session.metadata || {};

        // Generate a UUID for the new user
        const userId = crypto.randomUUID();

        const userObject = {
          id: userId,
          email: email,
          name: name,
          phone: metadata.phone || '',
          tier: metadata.tier || 'basic',
          major: metadata.major || '',
          target_role: metadata.target_role || '',
          university: metadata.university || '',
          grad_year: metadata.grad_year || '',
          linkedin_url: metadata.linkedin_url || '',
          streak_days: 0,
          wakeup_time: '07:00',
          wakeup_enabled: metadata.tier && metadata.tier !== 'basic' ? 'TRUE' : 'FALSE',
          created_at: new Date().toISOString(),
          stripe_customer_id: session.customer || '',
        };

        // Write user to Google Sheets
        await db.appendRow('users', userObject);

        logger.log('webhook', `New user created: ${email}`, {
          id: userId,
          tier: userObject.tier,
        });

        // Fire onboard agent in the background — don't await it
        require('../agents/onboard-agent').run(userObject).catch(err => {
          console.error('[webhook/stripe] Onboard agent error:', err.message);
          sendAlert(`[Onboard] Agent failed for ${email}: ${err.message}`);
        });

        return res.status(200).json({ received: true });
      }

      // Acknowledge all other event types
      return res.status(200).json({ received: true });
    } catch (err) {
      console.error('[webhook/stripe] Unhandled error:', err.message);
      sendAlert(`[Stripe] Webhook handler error: ${err.message}`);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// ---------------------------------------------------------------------------
// POST /webhook/call-response
// ---------------------------------------------------------------------------
// Handles Twilio keypress (DTMF) responses during wake-up calls.
// Digit 1 = snooze (call back in 10 minutes)
// Digit 2 = I'm up (increment streak)

app.post('/webhook/call-response', async (req, res) => {
  try {
    const { Digits, CallSid } = req.body;

    logger.log('webhook', `Call response received`, { CallSid, Digits });

    // Look up the call in wakeup_log by call_sid
    const result = await db.findRow('wakeup_log', 'call_sid', CallSid);

    if (!result) {
      logger.warn('webhook', `No wakeup_log entry found for CallSid: ${CallSid}`);
      res.set('Content-Type', 'text/xml');
      return res.send('<Response><Say>Thank you for your response.</Say></Response>');
    }

    const { row, rowNumber } = result;

    if (Digits === '1') {
      // Snooze — increment snooze_count
      const currentSnooze = parseInt(row.snooze_count, 10) || 0;
      await db.updateRow('wakeup_log', rowNumber, {
        snooze_count: String(currentSnooze + 1),
      });

      logger.log('webhook', `Snooze activated for CallSid: ${CallSid}`, {
        snooze_count: currentSnooze + 1,
      });

      res.set('Content-Type', 'text/xml');
      return res.send(
        '<Response><Say>Snooze activated. I\'ll call back in 10 minutes.</Say></Response>'
      );
    }

    if (Digits === '2') {
      // I'm up — update outcome and increment streak
      const userId = row.user_id;

      // Find the user to get current streak
      const userResult = await db.findRow('users', 'id', userId);

      let streak = 1;
      if (userResult) {
        const currentStreak = parseInt(userResult.row.streak_days, 10) || 0;
        streak = currentStreak + 1;

        // Update user's streak_days
        await db.updateRow('users', userResult.rowNumber, {
          streak_days: String(streak),
        });
      }

      // Update wakeup_log: outcome and streak_after
      await db.updateRow('wakeup_log', rowNumber, {
        outcome: 'answered',
        streak_after: String(streak),
      });

      logger.log('webhook', `User answered wake-up call`, {
        CallSid,
        userId,
        streak,
      });

      res.set('Content-Type', 'text/xml');
      return res.send(
        `<Response><Say>Great job! Your streak is now ${streak} days. Go crush it today!</Say></Response>`
      );
    }

    // Default response for any other digit
    res.set('Content-Type', 'text/xml');
    return res.send('<Response><Say>Thank you for your response.</Say></Response>');
  } catch (err) {
    console.error('[webhook/call-response] Error:', err.message);
    sendAlert(`[Call Response] Webhook error: ${err.message}`);
    res.set('Content-Type', 'text/xml');
    return res.send('<Response><Say>Something went wrong. Please try again later.</Say></Response>');
  }
});

// ---------------------------------------------------------------------------
// POST /webhook/sms-reply
// ---------------------------------------------------------------------------
// Handles inbound SMS messages from Twilio.
// Matches the sender to a user, logs the reply against the latest open
// checkin_log entry, generates a contextual reply via Claude, and sends it.

app.post('/webhook/sms-reply', async (req, res) => {
  try {
    const { From, Body } = req.body;

    logger.log('webhook', `Inbound SMS received`, {
      from: From,
      bodyLength: Body ? Body.length : 0,
    });

    // Normalize the phone number and find the user
    const normalizedPhone = formatPhone(From);
    const userResult = await db.findRow('users', 'phone', normalizedPhone);

    if (userResult) {
      const { row: user } = userResult;

      // Find the latest checkin_log for this user where reply_received is empty
      const checkinRows = await db.findRows('checkin_log', 'user_id', user.id);

      // Find the most recent entry without a reply (iterate in reverse for latest)
      let openCheckin = null;
      for (let i = checkinRows.length - 1; i >= 0; i--) {
        if (!checkinRows[i].row.reply_received) {
          openCheckin = checkinRows[i];
          break;
        }
      }

      if (openCheckin) {
        // Update the checkin_log with the reply
        await db.updateRow('checkin_log', openCheckin.rowNumber, {
          reply_received: Body,
          replied_at: new Date().toISOString(),
        });

        logger.log('webhook', `Updated checkin_log with SMS reply`, {
          userId: user.id,
          checkinRow: openCheckin.rowNumber,
        });
      }

      // Generate a contextual reply using Claude
      const prompt = smsReplyPrompt(user, Body);
      const claudeResponse = await askClaude(prompt.system, prompt.user);
      const replyText = claudeResponse.reply || 'Thanks for your message! Keep crushing it!';

      // Send the reply via Twilio
      await sendSMS(From, replyText);

      logger.log('webhook', `Sent SMS reply to ${From}`, {
        userId: user.id,
        intent: claudeResponse.intent,
      });
    } else {
      logger.warn('webhook', `No user found for phone: ${normalizedPhone}`);
    }

    // Twilio always expects a TwiML response, even if empty
    res.set('Content-Type', 'text/xml');
    return res.send('<Response></Response>');
  } catch (err) {
    console.error('[webhook/sms-reply] Error:', err.message);
    sendAlert(`[SMS Reply] Webhook error: ${err.message}`);
    res.set('Content-Type', 'text/xml');
    return res.send('<Response></Response>');
  }
});

// ---------------------------------------------------------------------------
// POST /api/generate-resume
// ---------------------------------------------------------------------------
// Triggered from the Next.js dashboard to regenerate a resume for a user.
// Fires the onboard agent in the background and returns immediately.

app.post('/api/generate-resume', async (req, res) => {
  try {
    const { userId } = req.body;

    if (!userId) {
      return res.status(400).json({ error: 'userId is required' });
    }

    // Find the user in the users tab
    const userResult = await db.findRow('users', 'id', userId);

    if (!userResult) {
      return res.status(404).json({ error: 'User not found' });
    }

    logger.log('api', `Resume generation requested for user: ${userId}`);

    // Fire the onboard agent in the background (includes resume generation)
    require('../agents/onboard-agent').run(userResult.row).catch(err => {
      console.error('[api/generate-resume] Onboard agent error:', err.message);
      sendAlert(`[Resume] Generation failed for ${userId}: ${err.message}`);
    });

    return res.status(200).json({ status: 'started' });
  } catch (err) {
    console.error('[api/generate-resume] Error:', err.message);
    sendAlert(`[Resume API] Error: ${err.message}`);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// ---------------------------------------------------------------------------
// GET /health
// ---------------------------------------------------------------------------
// Health check endpoint. Verifies Sheets connectivity by reading the users tab
// and returns basic stats.

app.get('/health', async (req, res) => {
  try {
    const users = await db.readSheet('users');

    return res.status(200).json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      sheets: 'connected',
      users_count: users.length,
    });
  } catch (err) {
    console.error('[health] Health check failed:', err.message);
    sendAlert(`[Health] Check failed: ${err.message}`);
    return res.status(500).json({
      status: 'error',
      message: err.message,
    });
  }
});

// ---------------------------------------------------------------------------
// Cron Jobs (placeholders — agents will be built in later phases)
// ---------------------------------------------------------------------------
// Each cron job will require its respective agent and call agent.run().
// They are registered here so everything runs from a single PM2 process.

// Wake-up calls — every minute
cron.schedule('* * * * *', async () => {
  try {
    await wakeupAgent.run();
  } catch (err) {
    logger.error('cron', 'Wakeup agent failed', err.message);
    sendAlert(`Wakeup cron error: ${err.message}`);
  }
});

// Check-in SMS — Sunday 6PM ET
cron.schedule('0 18 * * 0', async () => {
  try {
    await checkinAgent.runSmsCheckin();
  } catch (err) {
    logger.error('cron', 'Checkin SMS agent failed', err.message);
    sendAlert(`Checkin SMS cron error: ${err.message}`);
  }
});

// Weekly digest email — Monday 8AM ET
cron.schedule('0 8 * * 1', async () => {
  try {
    await checkinAgent.runWeeklyDigest();
  } catch (err) {
    logger.error('cron', 'Weekly digest agent failed', err.message);
    sendAlert(`Weekly digest cron error: ${err.message}`);
  }
});

// Content generation — Monday 8AM ET
cron.schedule('0 8 * * 1', async () => {
  try {
    await contentAgent.run();
  } catch (err) {
    logger.error('cron', 'Content agent failed', err.message);
    sendAlert(`Content cron error: ${err.message}`);
  }
});

// Social posting — every 30 minutes
cron.schedule('*/30 * * * *', async () => {
  try {
    await socialPostAgent.run();
  } catch (err) {
    logger.error('cron', 'Social post agent failed', err.message);
    sendAlert(`Social post cron error: ${err.message}`);
  }
});

// Churn detection — every 6 hours
cron.schedule('0 */6 * * *', async () => {
  try {
    await churnAgent.run();
  } catch (err) {
    logger.error('cron', 'Churn agent failed', err.message);
    sendAlert(`Churn cron error: ${err.message}`);
  }
});

// ---------------------------------------------------------------------------
// Start server
// ---------------------------------------------------------------------------

app.listen(3001, () => {
  logger.log('server', 'Webhook server started on port 3001');
});
