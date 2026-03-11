// agents/churn-agent.js — Churn detection agent
// CommonJS only
//
// Cron: every 6 hours (0 */6 * * *)
//
// Detects 4 churn signals per user:
//   1. cold         — no activity in 5+ days
//   2. low_apps     — fewer than 2 job applications this week (Premium/Concierge)
//   3. streak_broken — streak_days dropped to 0 today
//   4. upgrade_ready — Basic user, 30+ days old, used all 3 resume slots
//
// Also detects wins: job_tracker entries with status === 'offer' that haven't
// already received a congrats message. Sends celebratory email + SMS.
//
// For each new signal, Claude generates a personalized message which is sent
// via Composio Gmail and optionally Twilio SMS. All signals are logged to the
// churn_signals tab with deduplication (same signal type + user within 48h is skipped).

require('../shared/env-check');

const { readSheet, appendRow, findRows, findRow } = require('../shared/db');
const { askClaude } = require('../shared/claude');
const { execute } = require('../shared/composio');
const { sendSMS, formatPhone } = require('../shared/twilio');
const { log, error } = require('../shared/logger');
const { sendAlert } = require('../shared/alert');
const { churnMessagePrompt, congratsMessagePrompt } = require('../shared/prompts');
const { v4: uuidv4 } = require('uuid');

const SOURCE = 'churn-agent';
const COMPOSIO_USER_GAPPS = process.env.COMPOSIO_USER_GAPPS;

// ---------------------------------------------------------------------------
// run()
// ---------------------------------------------------------------------------
// Main entry point. Called by the cron scheduler every 6 hours.
// Loads all data, detects churn signals and wins, takes action on each,
// and logs a summary of everything that happened.

async function run() {
  const startTime = Date.now();
  log(SOURCE, 'Churn detection agent started');

  try {
    // ------------------------------------------------------------------
    // Step 1: Load all data
    // ------------------------------------------------------------------
    let users, jobTracker, wakeupLog, churnSignals;

    try {
      users = await readSheet('users');
    } catch (err) {
      console.error(`[${SOURCE}] Failed to read users sheet:`, err);
      await sendAlert(`[Churn] Failed to read users sheet: ${err.message}`);
      return;
    }

    try {
      jobTracker = await readSheet('job_tracker');
    } catch (err) {
      console.error(`[${SOURCE}] Failed to read job_tracker sheet:`, err);
      await sendAlert(`[Churn] Failed to read job_tracker sheet: ${err.message}`);
      return;
    }

    try {
      wakeupLog = await readSheet('wakeup_log');
    } catch (err) {
      console.error(`[${SOURCE}] Failed to read wakeup_log sheet:`, err);
      await sendAlert(`[Churn] Failed to read wakeup_log sheet: ${err.message}`);
      return;
    }

    try {
      churnSignals = await readSheet('churn_signals');
    } catch (err) {
      console.error(`[${SOURCE}] Failed to read churn_signals sheet:`, err);
      await sendAlert(`[Churn] Failed to read churn_signals sheet: ${err.message}`);
      return;
    }

    const now = new Date();
    const today = now.toISOString().slice(0, 10); // YYYY-MM-DD
    const fiveDaysAgo = new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000);
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const fortyEightHoursAgo = new Date(now.getTime() - 48 * 60 * 60 * 1000);
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    log(SOURCE, `Loaded data — users: ${users.length}, jobs: ${jobTracker.length}, wakeups: ${wakeupLog.length}, signals: ${churnSignals.length}`);
    log(SOURCE, `Today: ${today}, 5 days ago: ${fiveDaysAgo.toISOString().slice(0, 10)}, 7 days ago: ${sevenDaysAgo.toISOString().slice(0, 10)}`);

    // ------------------------------------------------------------------
    // Step 2: Detect churn signals
    // ------------------------------------------------------------------
    // Each detected signal is { user, signalType }
    const detectedSignals = [];

    for (const user of users) {
      try {
        // Filter wakeup_log and job_tracker entries for this user once,
        // so we don't repeat the filtering for each signal check.
        const userWakeups = wakeupLog.filter((w) => w.user_id === user.id);
        const userJobs = jobTracker.filter((j) => j.user_id === user.id);

        // ---------------------------------------------------------------
        // a) cold — no activity in 5+ days
        // ---------------------------------------------------------------
        // Check wakeup_log: any entry for this user in the last 5 days?
        const recentWakeup = userWakeups.some((w) => {
          if (!w.called_at) return false;
          return new Date(w.called_at) >= fiveDaysAgo;
        });

        // Check job_tracker: any entry applied/updated in the last 5 days?
        const recentJob = userJobs.some((j) => {
          if (j.applied_at && new Date(j.applied_at) >= fiveDaysAgo) return true;
          if (j.follow_up_date && new Date(j.follow_up_date) >= fiveDaysAgo) return true;
          return false;
        });

        if (!recentWakeup && !recentJob) {
          detectedSignals.push({ user, signalType: 'cold' });
        }

        // ---------------------------------------------------------------
        // b) low_apps — fewer than 2 job applications this week
        //    (Premium/Concierge only)
        // ---------------------------------------------------------------
        if (user.tier === 'premium' || user.tier === 'concierge') {
          const appsThisWeek = userJobs.filter((j) => {
            if (!j.applied_at) return false;
            return new Date(j.applied_at) >= sevenDaysAgo;
          }).length;

          if (appsThisWeek < 2) {
            detectedSignals.push({ user, signalType: 'low_apps' });
          }
        }

        // ---------------------------------------------------------------
        // c) streak_broken — streak_days dropped to 0 today
        // ---------------------------------------------------------------
        // Check if the user's streak is currently 0
        if (user.streak_days === '0' || user.streak_days === 0) {
          // Check if there was a wakeup_log entry from yesterday with
          // a positive streak_after value — meaning the streak was alive
          // yesterday but is now broken.
          const hadStreakYesterday = userWakeups.some((w) => {
            if (!w.called_at) return false;
            const calledDate = w.called_at.slice(0, 10);
            const streakAfter = parseInt(w.streak_after, 10) || 0;
            return calledDate === yesterday && streakAfter > 0;
          });

          if (hadStreakYesterday) {
            detectedSignals.push({ user, signalType: 'streak_broken' });
          }
        }

        // ---------------------------------------------------------------
        // d) upgrade_ready — Basic user ripe for upgrade
        // ---------------------------------------------------------------
        if (user.tier === 'basic') {
          // Check if account is 30+ days old
          const createdAt = user.created_at ? new Date(user.created_at) : null;
          const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

          if (createdAt && createdAt <= thirtyDaysAgo) {
            // Count resumes for this user
            let resumeCount = 0;
            try {
              const resumeRows = await findRows('resumes', 'user_id', user.id);
              resumeCount = resumeRows.length;
            } catch (err) {
              console.error(`[${SOURCE}] Failed to read resumes for user ${user.id}:`, err);
              await sendAlert(`[Churn] Failed to read resumes for user ${user.id}: ${err.message}`);
            }

            if (resumeCount >= 3) {
              detectedSignals.push({ user, signalType: 'upgrade_ready' });
            }
          }
        }
      } catch (err) {
        console.error(`[${SOURCE}] Error detecting signals for user ${user.id}:`, err);
        await sendAlert(`[Churn] Error detecting signals for user ${user.id}: ${err.message}`);
      }
    }

    log(SOURCE, `Total users scanned: ${users.length}`);
    log(SOURCE, `Raw signals detected: ${detectedSignals.length}`);

    // Count signals by type for logging
    const signalCounts = {};
    for (const sig of detectedSignals) {
      signalCounts[sig.signalType] = (signalCounts[sig.signalType] || 0) + 1;
    }
    log(SOURCE, 'Signals detected by type', signalCounts);

    // ------------------------------------------------------------------
    // Step 3: Deduplicate signals
    // ------------------------------------------------------------------
    // Skip if there's already a signal of the same type for this user
    // detected in the last 48 hours, to avoid spamming.
    const newSignals = [];
    let skippedCount = 0;

    for (const sig of detectedSignals) {
      const isDuplicate = churnSignals.some((existing) => {
        if (existing.user_id !== sig.user.id) return false;
        if (existing.signal_type !== sig.signalType) return false;
        if (!existing.detected_at) return false;
        return new Date(existing.detected_at) >= fortyEightHoursAgo;
      });

      if (isDuplicate) {
        skippedCount++;
      } else {
        newSignals.push(sig);
      }
    }

    log(SOURCE, `Signals after dedup: ${newSignals.length} new, ${skippedCount} skipped (duplicate within 48h)`);

    // ------------------------------------------------------------------
    // Step 4: Take action on each signal
    // ------------------------------------------------------------------
    let actionsTaken = 0;

    for (const sig of newSignals) {
      const { user, signalType } = sig;

      try {
        // Generate personalized message via Claude
        let messageData;
        try {
          const prompt = churnMessagePrompt(user, signalType);
          messageData = await askClaude(prompt.system, prompt.user);
        } catch (err) {
          console.error(`[${SOURCE}] Claude failed for user ${user.id} signal ${signalType}:`, err);
          await sendAlert(`[Churn] Claude message generation failed for user ${user.id} (${signalType}): ${err.message}`);
          continue;
        }

        const { emailSubject, emailBody, smsMessage } = messageData;
        let actionDescription = '';

        if (signalType === 'cold' || signalType === 'low_apps' || signalType === 'streak_broken') {
          // Send re-engagement email via Composio Gmail
          try {
            await execute(COMPOSIO_USER_GAPPS, 'GMAIL_SEND_EMAIL', {
              to: user.email,
              subject: emailSubject,
              body: emailBody,
            });
            actionDescription = `Email sent to ${user.email}`;
            log(SOURCE, `Re-engagement email sent to user ${user.id} (${signalType})`);
          } catch (err) {
            console.error(`[${SOURCE}] Email send failed for user ${user.id} (${signalType}):`, err);
            await sendAlert(`[Churn] Email send failed for user ${user.id} (${signalType}): ${err.message}`);
          }

          // For Premium/Concierge, also send SMS
          if (user.tier === 'premium' || user.tier === 'concierge') {
            try {
              await sendSMS(formatPhone(user.phone), smsMessage);
              actionDescription += `; SMS sent to ${user.phone}`;
              log(SOURCE, `Re-engagement SMS sent to user ${user.id} (${signalType})`);
            } catch (err) {
              console.error(`[${SOURCE}] SMS send failed for user ${user.id} (${signalType}):`, err);
              await sendAlert(`[Churn] SMS send failed for user ${user.id} (${signalType}): ${err.message}`);
            }
          }
        } else if (signalType === 'upgrade_ready') {
          // Send upgrade pitch email only via Composio Gmail
          try {
            await execute(COMPOSIO_USER_GAPPS, 'GMAIL_SEND_EMAIL', {
              to: user.email,
              subject: emailSubject,
              body: emailBody,
            });
            actionDescription = `Upgrade pitch email sent to ${user.email}`;
            log(SOURCE, `Upgrade pitch email sent to user ${user.id}`);
          } catch (err) {
            console.error(`[${SOURCE}] Upgrade email send failed for user ${user.id}:`, err);
            await sendAlert(`[Churn] Upgrade email send failed for user ${user.id}: ${err.message}`);
          }
        }

        // Log to churn_signals tab
        try {
          await appendRow('churn_signals', {
            id: uuidv4(),
            user_id: user.id,
            signal_type: signalType,
            detected_at: new Date().toISOString(),
            action_taken: actionDescription,
          });
        } catch (err) {
          console.error(`[${SOURCE}] Failed to log signal for user ${user.id}:`, err);
          await sendAlert(`[Churn] Failed to log signal for user ${user.id}: ${err.message}`);
        }

        actionsTaken++;
      } catch (err) {
        console.error(`[${SOURCE}] Unexpected error processing signal for user ${user.id} (${signalType}):`, err);
        await sendAlert(`[Churn] Unexpected error processing signal for user ${user.id} (${signalType}): ${err.message}`);
      }
    }

    log(SOURCE, `Actions taken: ${actionsTaken}`);

    // ------------------------------------------------------------------
    // Step 5: Detect wins (job offers)
    // ------------------------------------------------------------------
    // Look for job_tracker entries where status === 'offer' and check if
    // a congrats signal was already sent for this user+company combo.
    let winsDetected = 0;

    for (const user of users) {
      try {
        const userJobs = jobTracker.filter((j) => j.user_id === user.id);
        const offerJobs = userJobs.filter((j) => j.status === 'offer');

        for (const job of offerJobs) {
          try {
            // Check if we already sent a congrats for this user + company combo
            const alreadyCongratulated = churnSignals.some((s) => {
              return (
                s.user_id === user.id &&
                s.signal_type === 'offer_congrats' &&
                s.action_taken &&
                s.action_taken.includes(job.company)
              );
            });

            if (alreadyCongratulated) {
              continue;
            }

            // New offer detected — generate and send congrats
            log(SOURCE, `New offer detected for user ${user.id} at ${job.company} (${job.role})`);

            let congratsData;
            try {
              const prompt = congratsMessagePrompt(user, {
                company: job.company,
                role: job.role,
              });
              congratsData = await askClaude(prompt.system, prompt.user);
            } catch (err) {
              console.error(`[${SOURCE}] Claude failed for congrats user ${user.id}:`, err);
              await sendAlert(`[Churn] Claude congrats generation failed for user ${user.id}: ${err.message}`);
              continue;
            }

            const { emailSubject, emailBody, smsMessage } = congratsData;
            let actionDescription = '';

            // Send congrats email via Composio Gmail
            try {
              await execute(COMPOSIO_USER_GAPPS, 'GMAIL_SEND_EMAIL', {
                to: user.email,
                subject: emailSubject,
                body: emailBody,
              });
              actionDescription = `Congrats email sent to ${user.email} for ${job.company}`;
              log(SOURCE, `Congrats email sent to user ${user.id} for ${job.company}`);
            } catch (err) {
              console.error(`[${SOURCE}] Congrats email failed for user ${user.id}:`, err);
              await sendAlert(`[Churn] Congrats email failed for user ${user.id}: ${err.message}`);
            }

            // Send congrats SMS via Twilio
            try {
              await sendSMS(formatPhone(user.phone), smsMessage);
              actionDescription += `; Congrats SMS sent to ${user.phone}`;
              log(SOURCE, `Congrats SMS sent to user ${user.id} for ${job.company}`);
            } catch (err) {
              console.error(`[${SOURCE}] Congrats SMS failed for user ${user.id}:`, err);
              await sendAlert(`[Churn] Congrats SMS failed for user ${user.id}: ${err.message}`);
            }

            // Log to churn_signals tab
            try {
              await appendRow('churn_signals', {
                id: uuidv4(),
                user_id: user.id,
                signal_type: 'offer_congrats',
                detected_at: new Date().toISOString(),
                action_taken: actionDescription,
              });
            } catch (err) {
              console.error(`[${SOURCE}] Failed to log congrats for user ${user.id}:`, err);
              await sendAlert(`[Churn] Failed to log congrats for user ${user.id}: ${err.message}`);
            }

            winsDetected++;
          } catch (err) {
            console.error(`[${SOURCE}] Unexpected error processing offer for user ${user.id} at ${job.company}:`, err);
            await sendAlert(`[Churn] Unexpected error processing offer for user ${user.id} at ${job.company}: ${err.message}`);
          }
        }
      } catch (err) {
        console.error(`[${SOURCE}] Error checking wins for user ${user.id}:`, err);
        await sendAlert(`[Churn] Error checking wins for user ${user.id}: ${err.message}`);
      }
    }

    log(SOURCE, `Wins detected: ${winsDetected}`);

    // ------------------------------------------------------------------
    // Summary
    // ------------------------------------------------------------------
    const duration = Date.now() - startTime;
    log(SOURCE, 'Churn detection agent completed', {
      total_users_scanned: users.length,
      signals_detected: detectedSignals.length,
      signals_by_type: signalCounts,
      signals_skipped_dedup: skippedCount,
      actions_taken: actionsTaken,
      wins_detected: winsDetected,
      duration_ms: duration,
    });
  } catch (err) {
    console.error(`[${SOURCE}] Churn agent fatal error:`, err);
    await sendAlert(`[Churn] Fatal error: ${err.message}`);
  }
}

module.exports = { run };
