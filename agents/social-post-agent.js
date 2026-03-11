// agents/social-post-agent.js — Social post agent for publishing scheduled content
// CommonJS only
//
// Cron: every 30 minutes (*/30 * * * *)
//
// Reads the content_queue tab, finds posts that are due (posted === 'FALSE'
// and scheduled_at <= now), and publishes them to the appropriate platform
// via Composio. After a successful post, marks the row as posted.

require('../shared/env-check');

const { readSheet, updateRow } = require('../shared/db');
const { execute } = require('../shared/composio');
const { log, error } = require('../shared/logger');
const { sendAlert } = require('../shared/alert');

const SOURCE = 'social-post-agent';

// Career-related subreddits for Reddit posts
const CAREER_SUBREDDITS = [
  'careerguidance',
  'jobs',
  'resumes',
  'college',
  'internships',
];

// ---------------------------------------------------------------------------
// Helper: pickSubreddit(contentText)
// ---------------------------------------------------------------------------
// Picks a subreddit based on simple keyword matching against the post content.
// Falls back to rotating through the list based on the current date if no
// keywords match.

function pickSubreddit(contentText) {
  const text = (contentText || '').toLowerCase();

  // Simple keyword matching — check if the content mentions a topic
  // that maps naturally to a specific subreddit
  if (text.includes('resume') || text.includes('résumé') || text.includes('cv')) {
    return 'resumes';
  }
  if (text.includes('intern') || text.includes('internship')) {
    return 'internships';
  }
  if (text.includes('college') || text.includes('university') || text.includes('student') || text.includes('degree')) {
    return 'college';
  }
  if (text.includes('job search') || text.includes('hiring') || text.includes('application') || text.includes('interview')) {
    return 'jobs';
  }

  // No keyword match — rotate based on the current date so we spread
  // posts across subreddits evenly over time
  const dayOfYear = Math.floor(
    (Date.now() - new Date(new Date().getFullYear(), 0, 0).getTime()) / (1000 * 60 * 60 * 24)
  );
  return CAREER_SUBREDDITS[dayOfYear % CAREER_SUBREDDITS.length];
}

// ---------------------------------------------------------------------------
// Helper: truncateForTitle(text, maxLen)
// ---------------------------------------------------------------------------
// Truncates text to a maximum length suitable for a Reddit post title.
// Adds '...' if the text was truncated.

function truncateForTitle(text, maxLen = 50) {
  if (!text) return '';
  if (text.length <= maxLen) return text;
  return text.substring(0, maxLen - 3) + '...';
}

// ---------------------------------------------------------------------------
// run()
// ---------------------------------------------------------------------------
// Main entry point. Reads due posts from content_queue and publishes them
// to the correct platform via Composio, then marks them as posted.

async function run() {
  const startTime = Date.now();
  log(SOURCE, 'Social post agent started');

  try {
    // Step 1: Find due posts
    let rows;
    try {
      rows = await readSheet('content_queue');
    } catch (err) {
      console.error(`[${SOURCE}] Failed to read content_queue:`, err);
      await sendAlert(`[SocialPost] Failed to read content_queue: ${err.message}`);
      return;
    }

    // readSheet returns plain objects without row numbers. We need
    // row numbers for updateRow, so we track them manually.
    // Row 1 = headers, so the first data row is row 2 (index 0 + 2).
    const rowsWithNumbers = rows.map((row, index) => ({
      ...row,
      rowNumber: index + 2,
    }));

    const now = new Date().toISOString();

    // Filter for posts that are due: not yet posted and scheduled_at is in the past
    const duePosts = rowsWithNumbers.filter((post) => {
      if (post.posted !== 'FALSE') return false;
      if (!post.scheduled_at) return false;
      return post.scheduled_at <= now;
    });

    // Take first 5 to avoid rate limiting
    const batch = duePosts.slice(0, 5);

    if (batch.length === 0) {
      log(SOURCE, 'No posts due');
      return;
    }

    log(SOURCE, `Found ${duePosts.length} due post(s), processing batch of ${batch.length}`);

    let postedCount = 0;

    // Step 2: Post each item
    for (const post of batch) {
      try {
        const platform = (post.platform || '').toLowerCase();
        log(SOURCE, `Posting to ${platform} (row ${post.rowNumber})...`);

        if (platform === 'twitter') {
          try {
            await execute(
              process.env.COMPOSIO_USER_BRAND,
              'TWITTER_CREATE_TWEET',
              { text: post.content_text }
            );
          } catch (err) {
            console.error(`[${SOURCE}] Twitter post failed (row ${post.rowNumber}):`, err);
            await sendAlert(`[SocialPost] Twitter post failed (row ${post.rowNumber}): ${err.message}`);
            continue;
          }
        } else if (platform === 'linkedin') {
          try {
            await execute(
              process.env.COMPOSIO_USER_BRAND,
              'LINKEDIN_CREATE_POST',
              { text: post.content_text, visibility: 'PUBLIC' }
            );
          } catch (err) {
            console.error(`[${SOURCE}] LinkedIn post failed (row ${post.rowNumber}):`, err);
            await sendAlert(`[SocialPost] LinkedIn post failed (row ${post.rowNumber}): ${err.message}`);
            continue;
          }
        } else if (platform === 'instagram') {
          // Instagram requires an image
          if (!post.image_url) {
            log(SOURCE, `Skipping Instagram post (row ${post.rowNumber}) — no image_url provided`);
            continue;
          }

          try {
            await execute(
              process.env.COMPOSIO_USER_BRAND,
              'INSTAGRAM_CREATE_PHOTO_POST',
              { image_url: post.image_url, caption: post.content_text }
            );
          } catch (err) {
            console.error(`[${SOURCE}] Instagram post failed (row ${post.rowNumber}):`, err);
            await sendAlert(`[SocialPost] Instagram post failed (row ${post.rowNumber}): ${err.message}`);
            continue;
          }
        } else if (platform === 'reddit') {
          const subreddit = pickSubreddit(post.content_text);
          const title = truncateForTitle(post.content_text);

          try {
            await execute(
              process.env.COMPOSIO_USER_BRAND,
              'REDDIT_CREATE_POST',
              { subreddit: subreddit, title: title, text: post.content_text }
            );
          } catch (err) {
            console.error(`[${SOURCE}] Reddit post failed (row ${post.rowNumber}):`, err);
            await sendAlert(`[SocialPost] Reddit post failed (row ${post.rowNumber}): ${err.message}`);
            continue;
          }
        } else {
          log(SOURCE, `Unknown platform "${platform}" for row ${post.rowNumber} — skipping`);
          continue;
        }

        // Step 3: Update queue — mark as posted
        try {
          await updateRow('content_queue', post.rowNumber, {
            posted: 'TRUE',
            posted_at: new Date().toISOString(),
          });
        } catch (err) {
          console.error(`[${SOURCE}] Failed to update row ${post.rowNumber} after posting:`, err);
          await sendAlert(`[SocialPost] Failed to update row ${post.rowNumber} after posting: ${err.message}`);
          // Post was sent but row not updated — it may get reposted next cycle.
          // Still count it as posted for logging purposes.
        }

        log(SOURCE, `Successfully posted to ${platform} (row ${post.rowNumber})`);
        postedCount++;
      } catch (err) {
        console.error(`[${SOURCE}] Unexpected error posting row ${post.rowNumber}:`, err);
        await sendAlert(`[SocialPost] Unexpected error posting row ${post.rowNumber}: ${err.message}`);
        // Don't update the row — will retry next cycle
      }
    }

    const duration = Date.now() - startTime;
    log(SOURCE, `Social post agent completed`, {
      due: duePosts.length,
      attempted: batch.length,
      posted: postedCount,
      duration_ms: duration,
    });
  } catch (err) {
    console.error(`[${SOURCE}] Social post agent fatal error:`, err);
    await sendAlert(`[SocialPost] Fatal error: ${err.message}`);
  }
}

module.exports = { run };
