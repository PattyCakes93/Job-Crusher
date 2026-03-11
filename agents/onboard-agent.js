// agents/onboard-agent.js — Onboarding agent fired when a new user pays via Stripe
// CommonJS only
//
// This agent runs the full onboarding sequence for a new user:
//   1. Generate a tailored resume via Claude and upload to Drive
//   2. Run a LinkedIn profile audit via Claude and upload to Drive
//   3. Send a welcome email with resume summary + LinkedIn score
//   4. For Premium/Concierge tiers: send welcome SMS via Twilio
//
// Each step is wrapped in its own try/catch so a failure in one step
// does not prevent the remaining steps from running.

require('../shared/env-check');

const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const db = require('../shared/db');
const { askClaude } = require('../shared/claude');
const { execute } = require('../shared/composio');
const { sendSMS } = require('../shared/twilio');
const { log, error } = require('../shared/logger');
const { sendAlert } = require('../shared/alert');
const { resumePrompt, linkedinAuditPrompt } = require('../shared/prompts');

const SOURCE = 'onboard-agent';

// ---------------------------------------------------------------------------
// run(user)
// ---------------------------------------------------------------------------
// Main entry point. Receives the full user object from the users sheet.
// Runs all four onboarding steps, tracking which succeeded and which failed.
// Does not throw — the webhook already returned 200 before this was called.

async function run(user) {
  const startTime = Date.now();
  log(SOURCE, `Onboarding started for ${user.email}`);

  const results = {
    resume: false,
    linkedinAudit: false,
    welcomeEmail: false,
    premiumExtras: false,
  };

  let resumeData = null;
  let auditData = null;

  // -------------------------------------------------------------------------
  // Step 1: Generate Resume
  // -------------------------------------------------------------------------
  try {
    log(SOURCE, 'Step 1: Generating resume...');

    // Ask Claude to generate a structured resume from the user profile
    const prompt = resumePrompt(user);
    resumeData = await askClaude(prompt.system, prompt.user, 4096);

    log(SOURCE, `Resume generated for ${user.name || user.email}`);

    // Create the user's resume folder in Drive under resumes/
    const resumeFolderId = await db.createFolder(
      `resumes/${user.id}`,
      process.env.DRIVE_ROOT_ID
    );

    // Write resume JSON to a temp file
    const tempPath = `/tmp/resume-${user.id}.json`;
    fs.writeFileSync(tempPath, JSON.stringify(resumeData, null, 2), 'utf8');

    // Upload to Drive
    const uploadResult = await db.uploadFile(tempPath, 'resume-v1.json', resumeFolderId);

    // Clean up temp file
    try {
      fs.unlinkSync(tempPath);
    } catch (cleanupErr) {
      // Non-critical — log but don't fail the step
      error(SOURCE, `Failed to clean up temp file ${tempPath}`, cleanupErr.message);
    }

    // Calculate a basic ATS score from resume quality indicators
    const atsScore = calculateAtsScore(resumeData);

    // Append to the resumes tab in Sheets
    await db.appendRow('resumes', {
      id: uuidv4(),
      user_id: user.id,
      version: 1,
      job_title: user.target_role || '',
      ats_score: atsScore,
      drive_file_id: uploadResult.file_id,
      drive_url: uploadResult.file_url,
      created_at: new Date().toISOString(),
    });

    results.resume = true;
    log(SOURCE, 'Step 1 complete: Resume generated and uploaded');
  } catch (err) {
    console.error(`[${SOURCE}] Step 1 (Resume) failed:`, err.message);
    error(SOURCE, 'Step 1 (Resume) failed', err.message);
    await sendAlert(`[Onboard] Resume generation failed for ${user.email}: ${err.message}`);
  }

  // -------------------------------------------------------------------------
  // Step 2: LinkedIn Audit
  // -------------------------------------------------------------------------
  try {
    log(SOURCE, 'Step 2: Running LinkedIn audit...');

    // Ask Claude to audit the user's LinkedIn profile
    const prompt = linkedinAuditPrompt(user);
    auditData = await askClaude(prompt.system, prompt.user, 4096);

    log(SOURCE, `LinkedIn audit complete for ${user.name || user.email}`);

    // Create the user's audit folder in Drive under audits/
    const auditFolderId = await db.createFolder(
      `audits/${user.id}`,
      process.env.DRIVE_ROOT_ID
    );

    // Write audit JSON to a temp file
    const tempPath = `/tmp/audit-${user.id}.json`;
    fs.writeFileSync(tempPath, JSON.stringify(auditData, null, 2), 'utf8');

    // Upload to Drive
    await db.uploadFile(tempPath, 'linkedin-audit-v1.json', auditFolderId);

    // Clean up temp file
    try {
      fs.unlinkSync(tempPath);
    } catch (cleanupErr) {
      error(SOURCE, `Failed to clean up temp file ${tempPath}`, cleanupErr.message);
    }

    // Extract grades from the audit response.
    // The prompt schema uses "headline.suggested" and "about.suggested" structure,
    // so we derive letter grades from the overall score.
    const overallScore = auditData.overallScore || 0;
    const headlineGrade = deriveGrade(auditData.headline ? 'has_headline' : 'no_headline', overallScore);
    const summaryGrade = deriveGrade(auditData.about ? 'has_about' : 'no_about', overallScore);

    // Append to the linkedin_content tab in Sheets
    await db.appendRow('linkedin_content', {
      id: uuidv4(),
      user_id: user.id,
      overall_score: overallScore,
      headline_grade: headlineGrade,
      summary_grade: summaryGrade,
      rewritten_headline: auditData.headline ? auditData.headline.suggested : '',
      rewritten_summary: auditData.about ? auditData.about.suggested : '',
      created_at: new Date().toISOString(),
    });

    results.linkedinAudit = true;
    log(SOURCE, 'Step 2 complete: LinkedIn audit uploaded');
  } catch (err) {
    console.error(`[${SOURCE}] Step 2 (LinkedIn Audit) failed:`, err.message);
    error(SOURCE, 'Step 2 (LinkedIn Audit) failed', err.message);
    await sendAlert(`[Onboard] LinkedIn audit failed for ${user.email}: ${err.message}`);
  }

  // -------------------------------------------------------------------------
  // Step 3: Welcome Email
  // -------------------------------------------------------------------------
  try {
    log(SOURCE, 'Step 3: Sending welcome email...');

    const emailBody = buildWelcomeEmail(user, resumeData, auditData);

    await execute(
      process.env.COMPOSIO_USER_GAPPS,
      'GMAIL_SEND_EMAIL',
      {
        to: user.email,
        subject: 'Welcome to LaunchPad! Your career toolkit is ready \u{1F680}',
        body: emailBody,
      }
    );

    results.welcomeEmail = true;
    log(SOURCE, `Step 3 complete: Welcome email sent to ${user.email}`);
  } catch (err) {
    console.error(`[${SOURCE}] Step 3 (Welcome Email) failed:`, err.message);
    error(SOURCE, 'Step 3 (Welcome Email) failed', err.message);
    await sendAlert(`[Onboard] Welcome email failed for ${user.email}: ${err.message}`);
  }

  // -------------------------------------------------------------------------
  // Step 4: Premium/Concierge extras
  // -------------------------------------------------------------------------
  try {
    if (user.tier === 'premium' || user.tier === 'concierge') {
      log(SOURCE, `Step 4: Sending Premium/Concierge extras for tier "${user.tier}"...`);

      const wakeupTime = user.wakeup_time || '7:00 AM';
      const smsBody =
        `Welcome to LaunchPad Premium! Your wake-up calls start tomorrow at ${wakeupTime}. ` +
        'Reply STOP to opt out.';

      await sendSMS(user.phone, smsBody);

      results.premiumExtras = true;
      log(SOURCE, `Step 4 complete: Welcome SMS sent to ${user.phone}`);
    } else {
      // Not a premium/concierge user — skip this step
      results.premiumExtras = true; // Mark as "passed" since it wasn't needed
      log(SOURCE, `Step 4 skipped: User tier is "${user.tier}" (no premium extras needed)`);
    }
  } catch (err) {
    console.error(`[${SOURCE}] Step 4 (Premium Extras) failed:`, err.message);
    error(SOURCE, 'Step 4 (Premium Extras) failed', err.message);
    await sendAlert(`[Onboard] Premium extras failed for ${user.email}: ${err.message}`);
  }

  // -------------------------------------------------------------------------
  // Summary
  // -------------------------------------------------------------------------
  const duration = Date.now() - startTime;
  const succeeded = Object.entries(results)
    .filter(([, v]) => v)
    .map(([k]) => k);
  const failed = Object.entries(results)
    .filter(([, v]) => !v)
    .map(([k]) => k);

  log(SOURCE, `Onboarding finished for ${user.email}`, {
    duration_ms: duration,
    succeeded,
    failed,
  });

  if (failed.length > 0) {
    await sendAlert(
      `[Onboard] Partial failure for ${user.email}: ` +
      `succeeded=[${succeeded.join(', ')}] failed=[${failed.join(', ')}] ` +
      `(${duration}ms)`
    );
  }

  return results;
}

// ---------------------------------------------------------------------------
// Helper: calculateAtsScore(resumeData)
// ---------------------------------------------------------------------------
// Derives a rough ATS compatibility score (0-100) based on how complete
// and well-structured the generated resume is. This is a heuristic, not
// a real ATS scan — it rewards having the key sections filled out.

function calculateAtsScore(resumeData) {
  if (!resumeData) return 0;

  let score = 0;

  // Has a name and title
  if (resumeData.name) score += 10;
  if (resumeData.title) score += 5;

  // Has a summary (2+ sentences preferred)
  if (resumeData.summary) {
    score += 10;
    if (resumeData.summary.length > 100) score += 5;
  }

  // Has skills listed
  if (Array.isArray(resumeData.skills) && resumeData.skills.length > 0) {
    score += 10;
    if (resumeData.skills.length >= 5) score += 5;
    if (resumeData.skills.length >= 10) score += 5;
  }

  // Has experience entries with bullet points
  if (Array.isArray(resumeData.experience) && resumeData.experience.length > 0) {
    score += 15;
    const bulletsCount = resumeData.experience.reduce(
      (sum, exp) => sum + (Array.isArray(exp.bullets) ? exp.bullets.length : 0),
      0
    );
    if (bulletsCount >= 5) score += 5;
    if (bulletsCount >= 10) score += 5;
  }

  // Has education
  if (Array.isArray(resumeData.education) && resumeData.education.length > 0) {
    score += 10;
  }

  // Has certifications
  if (Array.isArray(resumeData.certifications) && resumeData.certifications.length > 0) {
    score += 5;
  }

  // Has contact info (from user profile, implied by prompt)
  score += 10;

  // Cap at 100
  return Math.min(score, 100);
}

// ---------------------------------------------------------------------------
// Helper: deriveGrade(indicator, overallScore)
// ---------------------------------------------------------------------------
// Converts a section presence indicator and overall score into a letter grade.
// Used for the linkedin_content tab's headline_grade and summary_grade fields.

function deriveGrade(indicator, overallScore) {
  // If the section exists in the audit, weight it more toward the overall score
  const hasSection = indicator.startsWith('has_');

  if (!hasSection) return 'D';
  if (overallScore >= 80) return 'A';
  if (overallScore >= 60) return 'B';
  if (overallScore >= 40) return 'C';
  return 'D';
}

// ---------------------------------------------------------------------------
// Helper: buildWelcomeEmail(user, resumeData, auditData)
// ---------------------------------------------------------------------------
// Constructs the HTML body for the welcome email. Includes resume summary,
// LinkedIn score, and next steps tailored to the user's tier.

function buildWelcomeEmail(user, resumeData, auditData) {
  const name = user.name || 'there';

  // Resume section — show summary if available
  let resumeSection = '';
  if (resumeData) {
    resumeSection =
      `<h3>Your Resume</h3>` +
      `<p>We've generated a tailored resume for your target role: <strong>${user.target_role || 'your dream job'}</strong>.</p>` +
      `<p><em>${resumeData.summary || 'Your personalized resume is ready for review.'}</em></p>` +
      `<p>Skills highlighted: ${Array.isArray(resumeData.skills) ? resumeData.skills.slice(0, 8).join(', ') : 'N/A'}</p>`;
  } else {
    resumeSection =
      `<h3>Your Resume</h3>` +
      `<p>We're still working on your resume — you'll receive it shortly.</p>`;
  }

  // LinkedIn section — show score and top recommendations
  let linkedinSection = '';
  if (auditData) {
    const score = auditData.overallScore || 'N/A';
    const topActions = Array.isArray(auditData.topActions)
      ? auditData.topActions.slice(0, 3)
      : [];

    linkedinSection =
      `<h3>LinkedIn Profile Audit</h3>` +
      `<p>Your LinkedIn score: <strong>${score}/100</strong></p>`;

    if (auditData.headline && auditData.headline.suggested) {
      linkedinSection += `<p>Suggested headline: <em>${auditData.headline.suggested}</em></p>`;
    }

    if (topActions.length > 0) {
      linkedinSection += `<p>Top recommendations:</p><ul>`;
      for (const action of topActions) {
        linkedinSection += `<li>${action}</li>`;
      }
      linkedinSection += `</ul>`;
    }
  } else {
    linkedinSection =
      `<h3>LinkedIn Profile Audit</h3>` +
      `<p>We're still analyzing your LinkedIn profile — results coming soon.</p>`;
  }

  // Next steps based on tier
  let nextSteps = '';
  if (user.tier === 'concierge') {
    nextSteps =
      `<h3>Next Steps (Concierge)</h3>` +
      `<ul>` +
      `<li>Your daily wake-up calls start tomorrow</li>` +
      `<li>Bi-weekly coaching sessions will be scheduled within 48 hours</li>` +
      `<li>A human resume reviewer will reach out within 3 business days</li>` +
      `<li>Reply to this email anytime — your concierge team is standing by</li>` +
      `</ul>`;
  } else if (user.tier === 'premium') {
    nextSteps =
      `<h3>Next Steps (Premium)</h3>` +
      `<ul>` +
      `<li>Your wake-up calls start tomorrow (3x/week)</li>` +
      `<li>Weekly SMS check-ins begin this Sunday</li>` +
      `<li>Use the ATS optimizer to tailor your resume for each application</li>` +
      `<li>Track your applications in your job tracker dashboard</li>` +
      `</ul>`;
  } else {
    nextSteps =
      `<h3>Next Steps</h3>` +
      `<ul>` +
      `<li>Review your LinkedIn audit and implement the suggestions</li>` +
      `<li>Download your resume and customize it for each application</li>` +
      `<li>Start tracking your job applications in your dashboard</li>` +
      `<li>Consider upgrading to Premium for wake-up calls and weekly check-ins</li>` +
      `</ul>`;
  }

  return (
    `<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">` +
    `<h2>Welcome to LaunchPad, ${name}!</h2>` +
    `<p>We're excited to have you on board. Your career toolkit is ready and here's what we've prepared for you:</p>` +
    resumeSection +
    linkedinSection +
    nextSteps +
    `<hr style="margin: 24px 0;">` +
    `<p style="color: #666; font-size: 14px;">Questions? Just reply to this email. We're here to help you land your dream role.</p>` +
    `<p style="color: #666; font-size: 14px;">— The LaunchPad Team</p>` +
    `</div>`
  );
}

module.exports = { run };
