// telegram-bot/bot.js — Admin Telegram bot for controlling and monitoring LaunchPad
// CommonJS only

require('../shared/env-check');

const TelegramBot = require('node-telegram-bot-api');
const fs = require('fs');
const path = require('path');
const { readSheet, findRows } = require('../shared/db');
const { askClaude } = require('../shared/claude');
const { execute } = require('../shared/composio');
const { log, error } = require('../shared/logger');

// ---------------------------------------------------------------------------
// Bot instance
// ---------------------------------------------------------------------------

const bot = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, { polling: true });

const ALLOWED_CHAT_ID = parseInt(process.env.TELEGRAM_ALLOWED_CHAT_ID);
const COMPOSIO_USER_BRAND = process.env.COMPOSIO_USER_BRAND || 'launchpad-brand';

const VALID_TABS = [
  'users', 'resumes', 'linkedin_content', 'job_tracker',
  'wakeup_log', 'content_queue', 'checkin_log', 'churn_signals',
];

const LOG_FILE = path.join(__dirname, '..', 'logs', 'brain.log');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Checks whether the incoming message is from the authorized admin chat.
 * If not, sends "Unauthorized." and returns false.
 */
function isAuthorized(msg) {
  if (msg.chat.id === ALLOWED_CHAT_ID) {
    return true;
  }
  bot.sendMessage(msg.chat.id, 'Unauthorized.');
  return false;
}

/**
 * Telegram caps messages at 4096 characters. If text is longer, split into
 * chunks and send multiple messages sequentially.
 */
async function sendLong(chatId, text) {
  const MAX = 4096;
  if (text.length <= MAX) {
    await bot.sendMessage(chatId, text);
    return;
  }

  const chunks = [];
  let remaining = text;
  while (remaining.length > 0) {
    // Try to split at a newline within the limit for cleaner output
    let splitAt = remaining.lastIndexOf('\n', MAX);
    if (splitAt <= 0) {
      splitAt = MAX;
    }
    chunks.push(remaining.substring(0, splitAt));
    remaining = remaining.substring(splitAt);
  }

  for (const chunk of chunks) {
    await bot.sendMessage(chatId, chunk);
  }
}

// ---------------------------------------------------------------------------
// /start and /status — Live platform stats
// ---------------------------------------------------------------------------

bot.onText(/\/(start|status)/, async (msg) => {
  if (!isAuthorized(msg)) return;

  log('telegram', `/status command from chat ${msg.chat.id}`);

  try {
    // Gather data from sheets
    const [users, contentQueue, wakeupLog] = await Promise.all([
      readSheet('users'),
      readSheet('content_queue'),
      readSheet('wakeup_log'),
    ]);

    // User counts by tier
    const total = users.length;
    const basic = users.filter(u => (u.tier || '').toLowerCase() === 'basic').length;
    const premium = users.filter(u => (u.tier || '').toLowerCase() === 'premium').length;
    const concierge = users.filter(u => (u.tier || '').toLowerCase() === 'concierge').length;

    // Content queue counts
    const posted = contentQueue.filter(c => (c.posted || '').toUpperCase() === 'TRUE').length;
    const pending = contentQueue.filter(c => (c.posted || '').toUpperCase() !== 'TRUE').length;

    // Last 5 wakeup log entries
    const lastWakeups = wakeupLog.slice(-5);
    const wakeupList = lastWakeups.map(w =>
      `  ${w.user_id || '?'} @ ${w.called_at || w.scheduled_at || '?'} → ${w.outcome || 'unknown'}`
    ).join('\n') || '  (none)';

    // Read last 3 lines of brain.log
    let lastLogLines = '(no log file)';
    try {
      if (fs.existsSync(LOG_FILE)) {
        const logContent = fs.readFileSync(LOG_FILE, 'utf8').trim();
        const allLines = logContent.split('\n');
        lastLogLines = allLines.slice(-3).join('\n') || '(empty)';
      }
    } catch (logErr) {
      lastLogLines = `(error reading log: ${logErr.message})`;
    }

    // Uptime
    const uptimeSec = process.uptime();
    const hours = Math.floor(uptimeSec / 3600);
    const minutes = Math.floor((uptimeSec % 3600) / 60);

    const response = [
      '\ud83d\ude80 LaunchPad Status',
      '\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501',
      `Users: ${total} (Basic: ${basic} | Premium: ${premium} | Concierge: ${concierge})`,
      `Content Queue: ${pending} pending, ${posted} posted`,
      `Last Wakeups:`,
      wakeupList,
      `Uptime: ${hours}h ${minutes}m`,
      `Last Log:`,
      lastLogLines,
    ].join('\n');

    await sendLong(msg.chat.id, response);
  } catch (err) {
    console.error('[telegram] /status error:', err);
    error('telegram', '/status failed', err.message);
    // Don't call sendAlert — the bot IS the alert channel
    await bot.sendMessage(msg.chat.id, `Error: ${err.message}`);
  }
});

// ---------------------------------------------------------------------------
// /users [tier] — List users, optionally filtered by tier
// ---------------------------------------------------------------------------

bot.onText(/\/users\s*(.*)/, async (msg, match) => {
  if (!isAuthorized(msg)) return;

  const tierFilter = (match[1] || '').trim().toLowerCase();
  log('telegram', `/users command from chat ${msg.chat.id}`, { tier: tierFilter || 'all' });

  try {
    let users = await readSheet('users');

    if (tierFilter) {
      users = users.filter(u => (u.tier || '').toLowerCase() === tierFilter);
    }

    if (users.length === 0) {
      await bot.sendMessage(msg.chat.id, tierFilter
        ? `No users found with tier "${tierFilter}".`
        : 'No users found.');
      return;
    }

    // Show up to 20
    const display = users.slice(0, 20);
    const lines = display.map(u =>
      `${u.name || '—'} | ${u.email || '—'} | ${u.tier || '—'} | Streak: ${u.streak_days || 0} | Joined: ${u.created_at || '—'}`
    );

    const header = tierFilter
      ? `Users (${tierFilter}): ${users.length} total, showing ${display.length}`
      : `Users: ${users.length} total, showing ${display.length}`;

    await sendLong(msg.chat.id, header + '\n\n' + lines.join('\n'));
  } catch (err) {
    console.error('[telegram] /users error:', err);
    error('telegram', '/users failed', err.message);
    await bot.sendMessage(msg.chat.id, `Error: ${err.message}`);
  }
});

// ---------------------------------------------------------------------------
// /sheet [tab] [n] — View last N rows from any sheet tab
// ---------------------------------------------------------------------------

bot.onText(/\/sheet\s*(.*)/, async (msg, match) => {
  if (!isAuthorized(msg)) return;

  const args = (match[1] || '').trim().split(/\s+/);
  const tabName = args[0] || '';
  const n = parseInt(args[1]) || 5;

  log('telegram', `/sheet command from chat ${msg.chat.id}`, { tab: tabName, n });

  if (!tabName || !VALID_TABS.includes(tabName)) {
    await bot.sendMessage(
      msg.chat.id,
      `Valid tab names:\n${VALID_TABS.map(t => `  - ${t}`).join('\n')}\n\nUsage: /sheet [tab] [n]`
    );
    return;
  }

  try {
    const rows = await readSheet(tabName);

    if (rows.length === 0) {
      await bot.sendMessage(msg.chat.id, `Tab "${tabName}" has no data rows.`);
      return;
    }

    // Take last n rows
    const lastRows = rows.slice(-n);
    const lines = lastRows.map((row, i) => {
      const fields = Object.entries(row)
        .map(([key, val]) => `  ${key}: ${val}`)
        .join('\n');
      return `--- Row ${rows.length - lastRows.length + i + 1} ---\n${fields}`;
    });

    const header = `${tabName} — last ${lastRows.length} of ${rows.length} rows`;
    await sendLong(msg.chat.id, header + '\n\n' + lines.join('\n\n'));
  } catch (err) {
    console.error('[telegram] /sheet error:', err);
    error('telegram', '/sheet failed', err.message);
    await bot.sendMessage(msg.chat.id, `Error: ${err.message}`);
  }
});

// ---------------------------------------------------------------------------
// /run [agent] — Manually trigger an agent
// ---------------------------------------------------------------------------

bot.onText(/\/run\s*(.*)/, async (msg, match) => {
  if (!isAuthorized(msg)) return;

  const agentName = (match[1] || '').trim().toLowerCase();
  log('telegram', `/run command from chat ${msg.chat.id}`, { agent: agentName });

  if (!agentName) {
    await bot.sendMessage(msg.chat.id, 'Usage: /run [agent]\nAgents: wakeup, checkin-sms, checkin-digest, content, social-post, churn');
    return;
  }

  // Map agent names to their module and function
  const agentMap = {
    'onboard': null, // special case
    'wakeup': { path: '../agents/wakeup-agent', fn: 'run' },
    'checkin-sms': { path: '../agents/checkin-agent', fn: 'runSmsCheckin' },
    'checkin-digest': { path: '../agents/checkin-agent', fn: 'runWeeklyDigest' },
    'content': { path: '../agents/content-agent', fn: 'run' },
    'social-post': { path: '../agents/social-post-agent', fn: 'run' },
    'churn': { path: '../agents/churn-agent', fn: 'run' },
  };

  if (!(agentName in agentMap)) {
    await bot.sendMessage(msg.chat.id, `Unknown agent "${agentName}". Valid: ${Object.keys(agentMap).join(', ')}`);
    return;
  }

  if (agentName === 'onboard') {
    await bot.sendMessage(
      msg.chat.id,
      'Onboard requires a user object. Use /run wakeup, checkin-sms, checkin-digest, content, social-post, or churn.'
    );
    return;
  }

  try {
    await bot.sendMessage(msg.chat.id, `Running ${agentName}...`);
    const start = Date.now();

    const agentModule = require(agentMap[agentName].path);
    await agentModule[agentMap[agentName].fn]();

    const duration = Date.now() - start;
    await bot.sendMessage(msg.chat.id, `Done. ${agentName} completed in ${duration}ms`);
  } catch (err) {
    console.error(`[telegram] /run ${agentName} error:`, err);
    error('telegram', `/run ${agentName} failed`, err.message);
    await bot.sendMessage(msg.chat.id, `Error running ${agentName}: ${err.message}`);
  }
});

// ---------------------------------------------------------------------------
// /post [platform] [text] — Post to social media immediately via Composio
// ---------------------------------------------------------------------------

bot.onText(/\/post\s+(\S+)\s+([\s\S]+)/, async (msg, match) => {
  if (!isAuthorized(msg)) return;

  const platform = (match[1] || '').toLowerCase();
  const text = (match[2] || '').trim();

  log('telegram', `/post command from chat ${msg.chat.id}`, { platform, textLength: text.length });

  if (!text) {
    await bot.sendMessage(msg.chat.id, 'Usage: /post [twitter|linkedin|instagram|reddit] [text]');
    return;
  }

  try {
    let result;

    switch (platform) {
      case 'twitter':
        result = await execute(COMPOSIO_USER_BRAND, 'TWITTER_CREATE_TWEET', { text });
        await bot.sendMessage(msg.chat.id, `Posted to Twitter: "${text.substring(0, 100)}..."`);
        break;

      case 'linkedin':
        result = await execute(COMPOSIO_USER_BRAND, 'LINKEDIN_CREATE_POST', { text, visibility: 'PUBLIC' });
        await bot.sendMessage(msg.chat.id, `Posted to LinkedIn: "${text.substring(0, 100)}..."`);
        break;

      case 'instagram':
        await bot.sendMessage(msg.chat.id, 'Instagram requires an image. Use content-agent instead.');
        return;

      case 'reddit': {
        const title = text.substring(0, 50);
        result = await execute(COMPOSIO_USER_BRAND, 'REDDIT_CREATE_POST', { subreddit: 'careerguidance', title, text });
        await bot.sendMessage(msg.chat.id, `Posted to Reddit (r/careerguidance): "${title}..."`);
        break;
      }

      default:
        await bot.sendMessage(msg.chat.id, 'Unknown platform. Use: twitter, linkedin, instagram, reddit');
        return;
    }
  } catch (err) {
    console.error(`[telegram] /post ${platform} error:`, err);
    error('telegram', `/post ${platform} failed`, err.message);
    await bot.sendMessage(msg.chat.id, `Error posting to ${platform}: ${err.message}`);
  }
});

// ---------------------------------------------------------------------------
// /ask [question] — Ask Claude about platform health with live stats
// ---------------------------------------------------------------------------

bot.onText(/\/ask\s+([\s\S]+)/, async (msg, match) => {
  if (!isAuthorized(msg)) return;

  const question = (match[1] || '').trim();
  log('telegram', `/ask command from chat ${msg.chat.id}`, { question: question.substring(0, 80) });

  if (!question) {
    await bot.sendMessage(msg.chat.id, 'Usage: /ask [question]');
    return;
  }

  try {
    // Gather live stats for context
    const [users, contentQueue, churnSignals] = await Promise.all([
      readSheet('users'),
      readSheet('content_queue'),
      readSheet('churn_signals'),
    ]);

    const total = users.length;
    const basic = users.filter(u => (u.tier || '').toLowerCase() === 'basic').length;
    const premium = users.filter(u => (u.tier || '').toLowerCase() === 'premium').length;
    const concierge = users.filter(u => (u.tier || '').toLowerCase() === 'concierge').length;
    const pendingContent = contentQueue.filter(c => (c.posted || '').toUpperCase() !== 'TRUE').length;
    const postedContent = contentQueue.filter(c => (c.posted || '').toUpperCase() === 'TRUE').length;

    // Recent churn signals (last 7 days approximation — just take last 20)
    const recentChurn = churnSignals.slice(-20);
    const churnCount = recentChurn.length;

    const statsContext = [
      `Platform Stats:`,
      `- Total users: ${total} (Basic: ${basic}, Premium: ${premium}, Concierge: ${concierge})`,
      `- Content queue: ${pendingContent} pending, ${postedContent} posted`,
      `- Recent churn signals: ${churnCount}`,
      `- Uptime: ${Math.floor(process.uptime() / 3600)}h ${Math.floor((process.uptime() % 3600) / 60)}m`,
      '',
      `Question: ${question}`,
    ].join('\n');

    const systemPrompt = 'You are the LaunchPad platform admin assistant. Answer questions about the platform using the provided stats. Be concise.';

    const parsed = await askClaude(systemPrompt, statsContext + '\n\nRespond with JSON: { "answer": "your answer here" }');

    const answer = parsed.answer || JSON.stringify(parsed);
    await sendLong(msg.chat.id, answer);
  } catch (err) {
    console.error('[telegram] /ask error:', err);
    error('telegram', '/ask failed', err.message);
    await bot.sendMessage(msg.chat.id, `Error: ${err.message}`);
  }
});

// ---------------------------------------------------------------------------
// /logs [n] — View recent log file lines
// ---------------------------------------------------------------------------

bot.onText(/\/logs\s*(.*)/, async (msg, match) => {
  if (!isAuthorized(msg)) return;

  const n = parseInt((match[1] || '').trim()) || 20;
  log('telegram', `/logs command from chat ${msg.chat.id}`, { lines: n });

  try {
    if (!fs.existsSync(LOG_FILE)) {
      await bot.sendMessage(msg.chat.id, 'No log file found.');
      return;
    }

    const logContent = fs.readFileSync(LOG_FILE, 'utf8').trim();
    if (!logContent) {
      await bot.sendMessage(msg.chat.id, 'Log file is empty.');
      return;
    }

    const allLines = logContent.split('\n');
    const lastLines = allLines.slice(-n);
    const formatted = '```\n' + lastLines.join('\n') + '\n```';

    await sendLong(msg.chat.id, formatted);
  } catch (err) {
    console.error('[telegram] /logs error:', err);
    error('telegram', '/logs failed', err.message);
    await bot.sendMessage(msg.chat.id, `Error: ${err.message}`);
  }
});

// ---------------------------------------------------------------------------
// /queue — View next 10 pending content queue items
// ---------------------------------------------------------------------------

bot.onText(/\/queue/, async (msg) => {
  if (!isAuthorized(msg)) return;

  log('telegram', `/queue command from chat ${msg.chat.id}`);

  try {
    const queue = await readSheet('content_queue');
    const pending = queue.filter(c => (c.posted || '').toUpperCase() === 'FALSE');
    const next10 = pending.slice(0, 10);

    if (next10.length === 0) {
      await bot.sendMessage(msg.chat.id, 'Content queue is empty — no pending posts.');
      return;
    }

    const lines = next10.map((item, i) => {
      const contentPreview = (item.content_text || '').substring(0, 60);
      return `${i + 1}. [${item.platform || '?'}] ${item.scheduled_at || '?'} \u2014 ${contentPreview}`;
    });

    const response = [
      '\ud83d\udccb Content Queue (next 10)',
      '\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501',
      ...lines,
    ].join('\n');

    await sendLong(msg.chat.id, response);
  } catch (err) {
    console.error('[telegram] /queue error:', err);
    error('telegram', '/queue failed', err.message);
    await bot.sendMessage(msg.chat.id, `Error: ${err.message}`);
  }
});

// ---------------------------------------------------------------------------
// General message handler — show help for unrecognized messages
// ---------------------------------------------------------------------------

bot.on('message', (msg) => {
  if (!isAuthorized(msg)) return;

  // Skip if the message matched one of the command handlers above
  const text = (msg.text || '').trim();
  if (/^\/(start|status|users|sheet|run|post|ask|logs|queue)\b/.test(text)) {
    return;
  }

  const help = [
    'Available commands:',
    '/status \u2014 Live platform stats',
    '/users [tier] \u2014 List users',
    '/sheet [tab] [n] \u2014 View sheet data',
    '/run [agent] \u2014 Trigger an agent',
    '/post [platform] [text] \u2014 Post to social media',
    '/ask [question] \u2014 Ask about platform health',
    '/logs [n] \u2014 View recent logs',
    '/queue \u2014 View content queue',
  ].join('\n');

  bot.sendMessage(msg.chat.id, help);
});

// ---------------------------------------------------------------------------
// Startup log
// ---------------------------------------------------------------------------

log('telegram', 'Telegram admin bot started', { allowedChatId: ALLOWED_CHAT_ID });

// ---------------------------------------------------------------------------
// Graceful shutdown — notify admin before exiting
// ---------------------------------------------------------------------------

function shutdown(signal) {
  log('telegram', `Bot shutting down (${signal})`);
  bot.sendMessage(ALLOWED_CHAT_ID, `⚠️ LaunchPad bot shutting down (${signal})`).finally(() => {
    bot.stopPolling();
    process.exit(0);
  });
  // Force exit after 3 seconds if message fails to send
  setTimeout(() => process.exit(0), 3000);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

module.exports = bot;
