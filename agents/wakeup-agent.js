require('../shared/env-check');

const { readSheet, appendRow, findRows } = require('../shared/db');
const { askClaude } = require('../shared/claude');
const { execute } = require('../shared/composio');
const { twilioClient, makeCall, formatPhone } = require('../shared/twilio');
const { log, error } = require('../shared/logger');
const { sendAlert } = require('../shared/alert');
const { wakeupScriptPrompt } = require('../shared/prompts');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const AUDIO_DIR = '/var/www/html/audio';

async function run() {
  const startTime = Date.now();

  try {
    // Step 1: Find users due for a call
    const currentHHMM = new Date().toLocaleTimeString('en-US', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'America/New_York'
    });

    log(`Wakeup agent running at ${currentHHMM}`);

    let users;
    try {
      users = await readSheet('users');
    } catch (err) {
      console.error('Failed to read users sheet:', err);
      await sendAlert('Wakeup agent failed to read users sheet', err);
      return;
    }

    const dueUsers = users.filter(
      (user) => user.wakeup_enabled === 'TRUE' && user.wakeup_time === currentHHMM
    );

    log(`Users due for wake-up call: ${dueUsers.length}`);

    if (dueUsers.length === 0) {
      log(`No wake-up calls due at ${currentHHMM}`);
      return;
    }

    // Step 2: Check who was already called today
    let wakeupLog;
    try {
      wakeupLog = await readSheet('wakeup_log');
    } catch (err) {
      console.error('Failed to read wakeup_log sheet:', err);
      await sendAlert('Wakeup agent failed to read wakeup_log sheet', err);
      return;
    }

    const todayDate = new Date().toLocaleDateString('en-CA', {
      timeZone: 'America/New_York'
    }); // YYYY-MM-DD format

    const alreadyCalledUserIds = new Set(
      wakeupLog
        .filter(
          (entry) =>
            entry.called_at && entry.called_at.startsWith(todayDate)
        )
        .map((entry) => entry.user_id)
    );

    const usersToCall = dueUsers.filter(
      (user) => !alreadyCalledUserIds.has(user.id)
    );

    log(`Already called today: ${dueUsers.length - usersToCall.length}`);
    log(`Users to process: ${usersToCall.length}`);

    if (usersToCall.length === 0) {
      log('All due users have already been called today');
      return;
    }

    // Step 3: Process each user
    for (const user of usersToCall) {
      try {
        // a) Generate wake-up script
        let scriptData;
        try {
          const response = await askClaude(wakeupScriptPrompt(user));
          scriptData = JSON.parse(response);
        } catch (err) {
          console.error(`Failed to generate wake-up script for user ${user.id}:`, err);
          await sendAlert(`Failed to generate wake-up script for user ${user.id}`, err);
          continue;
        }

        const { script, tone, motivation_tip } = scriptData;
        log(`Generated script for user ${user.id} (tone: ${tone})`);

        // b) Generate TTS audio
        let audioUrl;
        let audioFilePath;
        try {
          if (!fs.existsSync(AUDIO_DIR)) {
            fs.mkdirSync(AUDIO_DIR, { recursive: true });
          }

          const timestamp = Date.now();
          const audioFileName = `wakeup-${user.id}-${timestamp}.mp3`;
          audioFilePath = path.join(AUDIO_DIR, audioFileName);
          audioUrl = `${process.env.BASE_URL}/audio/${audioFileName}`;

          const ttsResult = await execute(
            process.env.COMPOSIO_USER_GAPPS,
            'ELEVENLABS_TEXT_TO_SPEECH',
            {
              text: script,
              voice_id: process.env.ELEVENLABS_VOICE_ID,
              model_id: 'eleven_monolingual_v1'
            }
          );

          fs.writeFileSync(audioFilePath, Buffer.from(ttsResult, 'base64'));
          log(`TTS audio saved to ${audioFilePath}`);
        } catch (err) {
          console.error(`Failed to generate TTS audio for user ${user.id}:`, err);
          await sendAlert(`Failed to generate TTS audio for user ${user.id}`, err);
          continue;
        }

        // c) Make the call
        let callSid;
        try {
          const twimlString = `<Response>
  <Play>${audioUrl}</Play>
  <Gather numDigits="1" action="${process.env.BASE_URL}/webhook/call-response" method="POST">
    <Say>Press 1 to snooze for 10 minutes. Press 2 if you're up and ready.</Say>
  </Gather>
  <Say>No response received. Have a great day!</Say>
</Response>`;

          const callResult = await twilioClient.calls.create({
            twiml: twimlString,
            to: formatPhone(user.phone),
            from: process.env.TWILIO_PHONE_NUMBER
          });

          callSid = callResult.sid;
          log(`Call placed for user ${user.id}, SID: ${callSid}`);
        } catch (err) {
          console.error(`Failed to make call for user ${user.id}:`, err);
          await sendAlert(`Failed to make wake-up call for user ${user.id}`, err);
          continue;
        }

        // d) Log the call
        try {
          await appendRow('wakeup_log', {
            id: uuidv4(),
            user_id: user.id,
            call_sid: callSid,
            scheduled_at: `${todayDate}T${user.wakeup_time}:00`,
            called_at: new Date().toISOString(),
            outcome: 'pending',
            snooze_count: 0,
            streak_before: user.streak_days,
            streak_after: ''
          });
          log(`Logged wake-up call for user ${user.id}`);
        } catch (err) {
          console.error(`Failed to log call for user ${user.id}:`, err);
          await sendAlert(`Failed to log wake-up call for user ${user.id}`, err);
        }
      } catch (err) {
        console.error(`Unexpected error processing user ${user.id}:`, err);
        await sendAlert(`Unexpected error processing wake-up call for user ${user.id}`, err);
      }
    }

    // Step 4: Clean up old audio files
    try {
      if (fs.existsSync(AUDIO_DIR)) {
        const files = fs.readdirSync(AUDIO_DIR);
        const now = Date.now();
        const twentyFourHours = 24 * 60 * 60 * 1000;
        let cleanedCount = 0;

        for (const file of files) {
          if (!file.endsWith('.mp3')) continue;

          const filePath = path.join(AUDIO_DIR, file);
          const stats = fs.statSync(filePath);

          if (now - stats.mtimeMs > twentyFourHours) {
            fs.unlinkSync(filePath);
            cleanedCount++;
          }
        }

        log(`Cleaned up ${cleanedCount} old audio file(s)`);
      }
    } catch (err) {
      console.error('Failed to clean up old audio files:', err);
      await sendAlert('Wakeup agent failed to clean up old audio files', err);
    }

    const duration = Date.now() - startTime;
    log(`Wakeup agent completed in ${duration}ms`);
  } catch (err) {
    console.error('Wakeup agent fatal error:', err);
    await sendAlert('Wakeup agent fatal error', err);
  }
}

module.exports = { run };
