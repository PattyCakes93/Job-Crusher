// shared/claude.js — Anthropic client + helper
// CommonJS only
// DEV MODE: When ANTHROPIC_API_KEY is not set, returns mock responses so agents can run end-to-end

const logger = require('./logger');
const { sendAlert } = require('./alert');

const DEV_MODE = !process.env.ANTHROPIC_API_KEY;

let claude = null;
if (!DEV_MODE) {
  const Anthropic = require('@anthropic-ai/sdk');
  claude = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
} else {
  logger.warn('claude', 'No ANTHROPIC_API_KEY set — running in DEV MODE with mock responses');
}

// Mock responses keyed by keywords found in the system/user prompt
function getMockResponse(systemPrompt, userPrompt) {
  const combined = (systemPrompt + ' ' + userPrompt).toLowerCase();

  if (combined.includes('resume') || combined.includes('résumé')) {
    return {
      name: 'Alex Johnson',
      contact: { email: 'alex@example.com', phone: '+15551234567', linkedin: 'linkedin.com/in/alexjohnson' },
      summary: 'Motivated computer science student with experience in full-stack development and data analysis. Seeking software engineering internship opportunities.',
      education: [{ institution: 'State University', degree: 'B.S. Computer Science', gpa: '3.7', graduation: '2027' }],
      experience: [{ company: 'Tech Startup Inc', role: 'Software Engineering Intern', duration: 'Summer 2025', highlights: ['Built REST API serving 10k requests/day', 'Reduced page load time by 40%'] }],
      skills: ['JavaScript', 'Python', 'React', 'Node.js', 'SQL', 'Git', 'AWS'],
      projects: [{ name: 'Campus Events App', description: 'React Native app for university events with 500+ active users', tech: ['React Native', 'Firebase', 'Node.js'] }]
    };
  }

  if (combined.includes('linkedin audit') || combined.includes('linkedin_audit')) {
    return {
      overall_score: 72,
      headline_grade: 'B',
      summary_grade: 'C+',
      rewritten_headline: 'CS Student | Full-Stack Developer | Building Products That Matter',
      rewritten_summary: 'Computer science student passionate about building software that solves real problems. Experience in full-stack development with React and Node.js. Looking to join a fast-paced team where I can grow and contribute.',
      recommendations: ['Add more quantified achievements', 'Include relevant coursework', 'Get 3+ recommendations from professors or managers']
    };
  }

  if (combined.includes('wake') || combined.includes('wakeup') || combined.includes('morning')) {
    return {
      script: 'Good morning! Rise and shine — today is another chance to get closer to your dream career. Remember, every application you send out is a step forward. Your streak is building, and momentum is on your side. Let\'s crush it today!',
      tone: 'energetic and encouraging',
      motivation_tip: 'Try applying to one new role before lunch today.'
    };
  }

  if (combined.includes('check-in') || combined.includes('checkin') || combined.includes('sms check')) {
    return {
      message: 'Hey! Quick weekly check-in: you applied to 3 jobs and kept your streak going for 5 days. How are you feeling about your search? Reply with a quick update!'
    };
  }

  if (combined.includes('weekly digest') || combined.includes('digest email')) {
    return {
      subject: 'Your LaunchPad Weekly Recap — Keep the momentum!',
      html_body: '<h2>Hi there!</h2><p>Here\'s your week in review:</p><ul><li>Applications sent: 3</li><li>Wake-up streak: 5 days</li><li>Resume score: 78/100</li></ul><p>Keep pushing — you\'re making real progress!</p><p>— The LaunchPad Team</p>'
    };
  }

  if (combined.includes('content') && (combined.includes('batch') || combined.includes('social') || combined.includes('7 posts'))) {
    return [
      { platform: 'twitter', content_text: 'Your resume is your first impression. Make it count. Here are 3 things recruiters look for in the first 6 seconds. 🧵', needs_image: false, image_prompt: null, scheduled_day: 'monday', scheduled_time: '10:00' },
      { platform: 'twitter', content_text: 'Hot take: networking isn\'t about collecting contacts. It\'s about building genuine relationships. Start by helping someone today.', needs_image: false, image_prompt: null, scheduled_day: 'wednesday', scheduled_time: '12:00' },
      { platform: 'linkedin', content_text: 'I reviewed 200+ student resumes last month. The #1 mistake? No quantified achievements.\n\nInstead of "Managed social media"\nTry "Grew Instagram following 340% in 3 months, generating 50+ event signups"\n\nNumbers tell stories. Stories land interviews.', needs_image: false, image_prompt: null, scheduled_day: 'tuesday', scheduled_time: '09:00' },
      { platform: 'linkedin', content_text: 'The job search can feel isolating. But here\'s what I\'ve seen: students who stay consistent — even 15 minutes a day of applications — land roles 2x faster than those who binge-apply once a month.\n\nConsistency > intensity.', needs_image: false, image_prompt: null, scheduled_day: 'thursday', scheduled_time: '09:00' },
      { platform: 'instagram', content_text: 'Your dream internship won\'t apply to itself. Start today. 💪 #CareerTips #CollegeLife #InternshipSeason', needs_image: true, image_prompt: 'Minimalist motivational poster with text "Start Today" on gradient background, modern design', scheduled_day: 'friday', scheduled_time: '11:00' },
      { platform: 'reddit', content_text: 'I\'ve been helping college students with their job searches and here\'s what I\'ve noticed works best: 1) Tailor every resume to the job description, 2) Follow up after 1 week, 3) Network with alumni on LinkedIn before applying. What strategies have worked for you?', needs_image: false, image_prompt: null, scheduled_day: 'saturday', scheduled_time: '10:00' },
      { platform: 'twitter', content_text: 'Sunday reminder: update your LinkedIn profile before the new week starts. Recruiters are most active Monday-Wednesday.', needs_image: false, image_prompt: null, scheduled_day: 'sunday', scheduled_time: '18:00' }
    ];
  }

  if (combined.includes('churn') || combined.includes('re-engage') || combined.includes('reengage')) {
    return {
      subject: 'We miss you! Your career goals are still waiting',
      email_body: '<p>Hey! We noticed you\'ve been quiet lately. No pressure — job searching is tough. But your goals haven\'t changed, and we\'re here to help.</p><p>Log back in and let\'s get your momentum going again. Even one application today makes a difference.</p>',
      sms_body: 'Hey! Haven\'t seen you on LaunchPad in a few days. Your career goals miss you. Open the app and apply to just ONE job today — you got this!'
    };
  }

  if (combined.includes('congrat') || combined.includes('offer')) {
    return {
      subject: 'YOU GOT THE OFFER! 🎉 Congratulations!',
      email_body: '<h2>Incredible news!</h2><p>You landed an offer — all that hard work paid off. We\'re so proud of you!</p><p>Here\'s a referral code for a friend: LAUNCH25. Share the love and help someone else crush their job search too.</p>',
      sms_body: 'YOU DID IT! 🎉 Congrats on the offer! Share code LAUNCH25 with a friend to give them 25% off their first month.',
      referral_code: 'LAUNCH25'
    };
  }

  if (combined.includes('sms reply') || combined.includes('reply to') || combined.includes('incoming message')) {
    return {
      reply: 'Thanks for the update! Sounds like you\'re making solid progress. Keep that energy going this week — I\'ll check in again on Sunday. 💪'
    };
  }

  // Fallback: return a generic answer
  if (combined.includes('answer') || combined.includes('question') || combined.includes('ask')) {
    return { answer: 'Everything looks healthy. Users are engaged, content is posting on schedule, and no critical issues detected.' };
  }

  // Default fallback
  return { status: 'ok', message: 'Mock response — no specific handler matched', dev_mode: true };
}

/**
 * Ask Claude a question and get a parsed JSON response.
 * In DEV MODE (no API key): returns realistic mock data.
 * In PROD MODE: calls the API, retries once on JSON parse failure.
 */
async function askClaude(systemPrompt, userPrompt, maxTokens = 2048) {
  // DEV MODE — return mock response
  if (DEV_MODE) {
    logger.log('claude', 'DEV MODE — returning mock response', { promptSnippet: userPrompt.substring(0, 80) });
    return getMockResponse(systemPrompt, userPrompt);
  }

  // PROD MODE — call Anthropic API
  const fullSystem = systemPrompt + '\nRespond ONLY with valid JSON, no markdown.';

  try {
    let response = await claude.messages.create({
      model: 'claude-sonnet-4-5-20250514',
      max_tokens: maxTokens,
      system: fullSystem,
      messages: [{ role: 'user', content: userPrompt }],
    });

    let text = response.content[0].text;

    // First attempt to parse
    try {
      return JSON.parse(text);
    } catch (parseErr) {
      logger.warn('claude', 'JSON parse failed on first attempt, retrying', {
        error: parseErr.message,
      });

      // Retry with explicit JSON instruction appended to user prompt
      response = await claude.messages.create({
        model: 'claude-sonnet-4-5-20250514',
        max_tokens: maxTokens,
        system: fullSystem,
        messages: [
          { role: 'user', content: userPrompt + '\nRespond ONLY with valid JSON' },
        ],
      });

      text = response.content[0].text;

      try {
        return JSON.parse(text);
      } catch (retryParseErr) {
        logger.error('claude', 'JSON parse failed on retry', {
          error: retryParseErr.message,
          rawText: text.substring(0, 500),
        });
        await sendAlert(
          `[Claude] JSON parse failed after retry: ${retryParseErr.message}`
        );
        throw retryParseErr;
      }
    }
  } catch (err) {
    console.error('[claude] askClaude error:', err.message);
    await sendAlert(`[Claude] API error: ${err.message}`);
    throw err;
  }
}

module.exports = { claude, askClaude, DEV_MODE };
