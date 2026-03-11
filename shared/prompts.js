// shared/prompts.js — Prompt builder functions for Claude
// CommonJS only
// Each returns { system, user } for use with askClaude()

/**
 * Generate a tailored resume JSON from a user profile.
 */
function resumePrompt(userData) {
  return {
    system:
      'You are an expert resume writer and career coach. You produce ATS-optimized, ' +
      'achievement-driven resumes tailored to the target role. ' +
      'Respond ONLY with valid JSON, no markdown.',
    user:
      `Generate a structured resume for the following user profile:\n\n` +
      `${JSON.stringify(userData, null, 2)}\n\n` +
      `Return JSON with this schema:\n` +
      `{\n` +
      `  "name": string,\n` +
      `  "title": string,\n` +
      `  "summary": string (2-3 sentences),\n` +
      `  "skills": string[],\n` +
      `  "experience": [{ "company": string, "role": string, "dates": string, "bullets": string[] }],\n` +
      `  "education": [{ "school": string, "degree": string, "year": string }],\n` +
      `  "certifications": string[]\n` +
      `}`,
  };
}

/**
 * Generate a LinkedIn profile audit with actionable recommendations.
 */
function linkedinAuditPrompt(userData) {
  return {
    system:
      'You are a LinkedIn optimization specialist. You analyze profiles and provide ' +
      'specific, actionable improvements that increase visibility and recruiter interest. ' +
      'Respond ONLY with valid JSON, no markdown.',
    user:
      `Audit this LinkedIn profile and provide recommendations:\n\n` +
      `${JSON.stringify(userData, null, 2)}\n\n` +
      `Return JSON with this schema:\n` +
      `{\n` +
      `  "overallScore": number (1-100),\n` +
      `  "headline": { "current": string, "suggested": string, "reason": string },\n` +
      `  "about": { "suggested": string, "reason": string },\n` +
      `  "experience": [{ "suggestion": string, "priority": "high"|"medium"|"low" }],\n` +
      `  "skills": { "add": string[], "remove": string[] },\n` +
      `  "topActions": string[]\n` +
      `}`,
  };
}

/**
 * Generate a 20-second motivational wake-up call script.
 */
function wakeupScriptPrompt(userData) {
  return {
    system:
      'You are an energetic, supportive career coach delivering a brief motivational ' +
      'wake-up call. Be warm, personal, and action-oriented. Keep it to roughly 20 seconds ' +
      'of spoken content. ' +
      'Respond ONLY with valid JSON, no markdown.',
    user:
      `Generate a 20-second wake-up call script for this user:\n\n` +
      `${JSON.stringify(userData, null, 2)}\n\n` +
      `Return JSON with this schema:\n` +
      `{\n` +
      `  "script": string (the spoken text, ~50-60 words),\n` +
      `  "tone": string,\n` +
      `  "keyMessage": string\n` +
      `}`,
  };
}

/**
 * Generate a weekly check-in SMS message.
 */
function checkinMessagePrompt(userData, weekStats) {
  return {
    system:
      'You are a supportive career accountability partner. Write a concise, encouraging ' +
      'SMS check-in message (max 160 characters ideally, 320 max). Reference specific ' +
      'progress when available. ' +
      'Respond ONLY with valid JSON, no markdown.',
    user:
      `Generate a weekly check-in SMS for this user:\n\n` +
      `User: ${JSON.stringify(userData, null, 2)}\n\n` +
      `This week's stats: ${JSON.stringify(weekStats, null, 2)}\n\n` +
      `Return JSON with this schema:\n` +
      `{\n` +
      `  "message": string (the SMS text),\n` +
      `  "characterCount": number,\n` +
      `  "sentiment": "encouraging"|"motivating"|"celebratory"|"supportive"\n` +
      `}`,
  };
}

/**
 * Generate a weekly email digest summarizing progress.
 */
function weeklyDigestPrompt(userData, weekStats) {
  return {
    system:
      'You are a career coach preparing a weekly progress email digest. Be data-driven ' +
      'but warm. Highlight wins, identify areas for improvement, and set clear next-week goals. ' +
      'Respond ONLY with valid JSON, no markdown.',
    user:
      `Generate a weekly email digest for this user:\n\n` +
      `User: ${JSON.stringify(userData, null, 2)}\n\n` +
      `This week's stats: ${JSON.stringify(weekStats, null, 2)}\n\n` +
      `Return JSON with this schema:\n` +
      `{\n` +
      `  "subject": string,\n` +
      `  "greeting": string,\n` +
      `  "highlights": string[],\n` +
      `  "statsSection": { "applications": number, "interviews": number, "responses": number, "summary": string },\n` +
      `  "improvements": string[],\n` +
      `  "nextWeekGoals": string[],\n` +
      `  "closingMessage": string\n` +
      `}`,
  };
}

/**
 * Generate a batch of 7 social media posts for the week.
 */
function contentBatchPrompt(brandVoice) {
  return {
    system:
      'You are an expert social media strategist and content creator. Generate a week of ' +
      'engaging, platform-optimized posts that build personal brand authority in the job market. ' +
      'Respond ONLY with valid JSON, no markdown.',
    user:
      `Generate 7 social media posts (one per day) for this brand voice:\n\n` +
      `${JSON.stringify(brandVoice, null, 2)}\n\n` +
      `Return JSON with this schema:\n` +
      `{\n` +
      `  "posts": [\n` +
      `    {\n` +
      `      "day": string (Monday-Sunday),\n` +
      `      "platform": "linkedin"|"twitter"|"both",\n` +
      `      "content": string,\n` +
      `      "hashtags": string[],\n` +
      `      "hook": string,\n` +
      `      "callToAction": string,\n` +
      `      "imagePrompt": string (description for AI image generation)\n` +
      `    }\n` +
      `  ]\n` +
      `}`,
  };
}

/**
 * Generate a re-engagement message for a user showing churn signals.
 */
function churnMessagePrompt(userData, signalType) {
  return {
    system:
      'You are a caring career support specialist reaching out to a user who may be ' +
      'disengaging. Be empathetic, not pushy. Acknowledge the difficulty of job searching ' +
      'and offer genuine value to re-engage them. ' +
      'Respond ONLY with valid JSON, no markdown.',
    user:
      `Generate a re-engagement message for this user:\n\n` +
      `User: ${JSON.stringify(userData, null, 2)}\n\n` +
      `Churn signal type: ${signalType}\n\n` +
      `Return JSON with this schema:\n` +
      `{\n` +
      `  "smsMessage": string (short, under 320 chars),\n` +
      `  "emailSubject": string,\n` +
      `  "emailBody": string,\n` +
      `  "tone": string,\n` +
      `  "valueOffer": string (what specific help we can provide)\n` +
      `}`,
  };
}

/**
 * Generate a congratulations message when a user lands a job.
 */
function congratsMessagePrompt(userData, jobDetails) {
  return {
    system:
      'You are an enthusiastic career coach celebrating a major win with your client. ' +
      'Be genuinely excited and personal. Reference their journey and the specific role. ' +
      'Respond ONLY with valid JSON, no markdown.',
    user:
      `Generate a congratulations message for this user who just landed a job:\n\n` +
      `User: ${JSON.stringify(userData, null, 2)}\n\n` +
      `Job details: ${JSON.stringify(jobDetails, null, 2)}\n\n` +
      `Return JSON with this schema:\n` +
      `{\n` +
      `  "smsMessage": string (short celebration, under 320 chars),\n` +
      `  "emailSubject": string,\n` +
      `  "emailBody": string,\n` +
      `  "socialPost": string (optional post they could share),\n` +
      `  "tone": string\n` +
      `}`,
  };
}

/**
 * Generate a reply to an incoming user SMS.
 */
function smsReplyPrompt(userData, incomingMessage) {
  return {
    system:
      'You are a helpful career assistant replying to a user SMS. Be concise (SMS-friendly), ' +
      'helpful, and action-oriented. If the user asks something you cannot answer, direct them ' +
      'to appropriate resources. Max 320 characters for the reply. ' +
      'Respond ONLY with valid JSON, no markdown.',
    user:
      `Generate a reply to this incoming SMS:\n\n` +
      `User: ${JSON.stringify(userData, null, 2)}\n\n` +
      `Incoming message: "${incomingMessage}"\n\n` +
      `Return JSON with this schema:\n` +
      `{\n` +
      `  "reply": string (the SMS reply text, max 320 chars),\n` +
      `  "intent": string (what the user is asking about),\n` +
      `  "actionNeeded": boolean,\n` +
      `  "actionType": string|null (e.g., "schedule_call", "update_resume", "none")\n` +
      `}`,
  };
}

module.exports = {
  resumePrompt,
  linkedinAuditPrompt,
  wakeupScriptPrompt,
  checkinMessagePrompt,
  weeklyDigestPrompt,
  contentBatchPrompt,
  churnMessagePrompt,
  congratsMessagePrompt,
  smsReplyPrompt,
};
