// agents/content-agent.js — Content generation agent
// CommonJS only
//
// Cron: Monday 8AM — generates a week's worth of social media posts (7 total).
//
// Flow:
//   1. Ask Claude for 7 platform-optimized posts using the LaunchPad brand voice
//   2. Generate images via FAL.ai for visual posts (Instagram, some LinkedIn)
//   3. Map scheduled_day + scheduled_time to real ISO timestamps for the week
//   4. Append all posts to the content_queue tab with posted=FALSE
//
// The social-post-agent picks up queued posts every 30 minutes and publishes them.

require('../shared/env-check');

const { appendRow } = require('../shared/db');
const { askClaude } = require('../shared/claude');
const { log, error } = require('../shared/logger');
const { sendAlert } = require('../shared/alert');
const { contentBatchPrompt } = require('../shared/prompts');
const { v4: uuidv4 } = require('uuid');
const https = require('https');

const SOURCE = 'content-agent';

// ---------------------------------------------------------------------------
// Brand voice definition — used to prompt Claude for on-brand content
// ---------------------------------------------------------------------------

const BRAND_VOICE = {
  name: 'LaunchPad',
  tone: 'motivational, Gen-Z friendly, practical',
  audience: 'US college students preparing for careers',
  topics: [
    'resume tips',
    'interview prep',
    'LinkedIn optimization',
    'networking',
    'internship hunting',
    'career mindset',
    'productivity',
  ],
};

// ---------------------------------------------------------------------------
// Day name → offset from Monday (0-indexed)
// ---------------------------------------------------------------------------

const DAY_OFFSETS = {
  monday: 0,
  tuesday: 1,
  wednesday: 2,
  thursday: 3,
  friday: 4,
  saturday: 5,
  sunday: 6,
};

// ---------------------------------------------------------------------------
// getScheduledDate(dayName, time)
// ---------------------------------------------------------------------------
// Converts a day name like 'monday' and a time like '10:00' to a full ISO
// datetime string for that day of the current week.
//
// Assumes the agent runs on Monday, so Monday = today. Tuesday = today + 1, etc.
// The time is treated as Eastern Time for consistency with the rest of the platform.

function getScheduledDate(dayName, time) {
  const now = new Date();

  // Get the current day of the week (0 = Sunday, 1 = Monday, ... 6 = Saturday)
  const currentDayOfWeek = now.getDay();

  // Calculate the date of this week's Monday
  // If today is Sunday (0), Monday was 6 days ago; otherwise subtract (currentDay - 1)
  const mondayOffset = currentDayOfWeek === 0 ? -6 : 1 - currentDayOfWeek;
  const monday = new Date(now);
  monday.setDate(now.getDate() + mondayOffset);

  // Get the target day's offset from Monday
  const dayOffset = DAY_OFFSETS[dayName.toLowerCase()];
  if (dayOffset === undefined) {
    // Fallback: if the day name is unrecognized, default to Monday
    log(SOURCE, `Unrecognized day name "${dayName}", defaulting to Monday`);
    return getScheduledDate('monday', time);
  }

  // Calculate the target date
  const targetDate = new Date(monday);
  targetDate.setDate(monday.getDate() + dayOffset);

  // Parse the time string (expected format: "HH:MM")
  const [hours, minutes] = (time || '10:00').split(':').map(Number);
  targetDate.setHours(hours, minutes, 0, 0);

  return targetDate.toISOString();
}

// ---------------------------------------------------------------------------
// httpsRequest(options, body)
// ---------------------------------------------------------------------------
// Promise wrapper around Node's https.request. Returns the parsed JSON
// response body. Used for FAL.ai API calls.

function httpsRequest(options, body) {
  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(parsed);
          } else {
            reject(new Error(`FAL.ai HTTP ${res.statusCode}: ${JSON.stringify(parsed)}`));
          }
        } catch (parseErr) {
          reject(new Error(`FAL.ai response parse error: ${data.substring(0, 500)}`));
        }
      });
    });

    req.on('error', (err) => reject(err));

    if (body) {
      req.write(JSON.stringify(body));
    }
    req.end();
  });
}

// ---------------------------------------------------------------------------
// generateImage(imagePrompt)
// ---------------------------------------------------------------------------
// Calls FAL.ai's Flux Schnell model to generate a square HD image from a text
// prompt. Posts to the queue endpoint, then polls the status URL until the
// image is ready.
//
// Returns the image URL string on success, or null on failure.

async function generateImage(imagePrompt) {
  try {
    // Step 1: Submit the image generation request to the FAL.ai queue
    const submitPayload = {
      prompt: imagePrompt,
      image_size: 'square_hd',
      num_images: 1,
    };

    const submitOptions = {
      hostname: 'queue.fal.run',
      port: 443,
      path: '/fal-ai/flux/schnell',
      method: 'POST',
      headers: {
        'Authorization': `Key ${process.env.FAL_API_KEY}`,
        'Content-Type': 'application/json',
      },
    };

    const queueResponse = await httpsRequest(submitOptions, submitPayload);
    log(SOURCE, `FAL.ai queue response received`, { request_id: queueResponse.request_id });

    // If the response already contains images (synchronous result), return immediately
    if (queueResponse.images && queueResponse.images.length > 0) {
      const imageUrl = queueResponse.images[0].url;
      log(SOURCE, `Image generated (sync): ${imageUrl}`);
      return imageUrl;
    }

    // Step 2: Poll the status URL until the image is ready
    // FAL.ai returns a request_id and status_url in the queue response
    const requestId = queueResponse.request_id;
    if (!requestId) {
      error(SOURCE, 'FAL.ai queue response missing request_id', queueResponse);
      return null;
    }

    const statusPath = `/fal-ai/flux/schnell/requests/${requestId}/status`;
    const resultPath = `/fal-ai/flux/schnell/requests/${requestId}`;

    // Poll up to 30 times with 2-second intervals (60 seconds max)
    const maxPolls = 30;
    const pollIntervalMs = 2000;

    for (let i = 0; i < maxPolls; i++) {
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));

      const statusOptions = {
        hostname: 'queue.fal.run',
        port: 443,
        path: statusPath,
        method: 'GET',
        headers: {
          'Authorization': `Key ${process.env.FAL_API_KEY}`,
        },
      };

      const statusResponse = await httpsRequest(statusOptions);

      if (statusResponse.status === 'COMPLETED') {
        // Fetch the full result to get the image URL
        const resultOptions = {
          hostname: 'queue.fal.run',
          port: 443,
          path: resultPath,
          method: 'GET',
          headers: {
            'Authorization': `Key ${process.env.FAL_API_KEY}`,
          },
        };

        const result = await httpsRequest(resultOptions);

        if (result.images && result.images.length > 0) {
          const imageUrl = result.images[0].url;
          log(SOURCE, `Image generated (async): ${imageUrl}`);
          return imageUrl;
        }

        error(SOURCE, 'FAL.ai result has no images', result);
        return null;
      }

      if (statusResponse.status === 'FAILED') {
        error(SOURCE, 'FAL.ai image generation failed', statusResponse);
        return null;
      }

      // Still IN_QUEUE or IN_PROGRESS — keep polling
    }

    // Timed out waiting for the image
    error(SOURCE, `FAL.ai image generation timed out after ${maxPolls * pollIntervalMs / 1000}s`);
    return null;
  } catch (err) {
    console.error(`[${SOURCE}] generateImage error:`, err);
    await sendAlert(`[Content] Image generation failed: ${err.message}`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// run()
// ---------------------------------------------------------------------------
// Main entry point. Generates 7 social media posts for the week, creates
// images for visual posts, and queues everything in the content_queue tab.

async function run() {
  const startTime = Date.now();
  log(SOURCE, 'Content generation agent started');

  try {
    // -----------------------------------------------------------------------
    // Step 1: Generate content batch via Claude
    // -----------------------------------------------------------------------
    let posts;
    try {
      log(SOURCE, 'Step 1: Generating content batch via Claude...');

      const prompt = contentBatchPrompt(BRAND_VOICE);
      const response = await askClaude(prompt.system, prompt.user, 4096);

      // The prompt schema wraps posts in a "posts" key, but Claude might return
      // a bare array. Handle both shapes defensively.
      if (Array.isArray(response)) {
        posts = response;
      } else if (response && Array.isArray(response.posts)) {
        posts = response.posts;
      } else {
        throw new Error('Unexpected Claude response shape — expected array or { posts: [] }');
      }

      log(SOURCE, `Claude generated ${posts.length} posts`);
    } catch (err) {
      console.error(`[${SOURCE}] Step 1 (Content generation) failed:`, err);
      await sendAlert(`[Content] Content generation via Claude failed: ${err.message}`);
      return;
    }

    // -----------------------------------------------------------------------
    // Step 2: Generate images for visual posts
    // -----------------------------------------------------------------------
    log(SOURCE, 'Step 2: Generating images for visual posts...');

    // Map each post with its resolved image URL
    const postsWithImages = [];

    for (const post of posts) {
      let imageUrl = '';

      if (post.needs_image === true && post.image_prompt) {
        log(SOURCE, `Generating image for ${post.platform} post (${post.scheduled_day}): "${post.image_prompt.substring(0, 80)}..."`);

        try {
          const result = await generateImage(post.image_prompt);
          imageUrl = result || '';
          log(SOURCE, `Image result for ${post.platform} (${post.scheduled_day}): ${imageUrl ? 'success' : 'failed (will queue without image)'}`);
        } catch (err) {
          console.error(`[${SOURCE}] Image generation failed for ${post.platform} (${post.scheduled_day}):`, err);
          await sendAlert(`[Content] Image generation failed for ${post.platform} post: ${err.message}`);
          // Continue — post will be queued without an image
        }
      }

      postsWithImages.push({ ...post, resolvedImageUrl: imageUrl });
    }

    const imageAttempts = posts.filter((p) => p.needs_image === true).length;
    const imageSuccesses = postsWithImages.filter((p) => p.resolvedImageUrl).length;
    log(SOURCE, `Image generation: ${imageSuccesses}/${imageAttempts} succeeded`);

    // -----------------------------------------------------------------------
    // Step 3 & 4: Schedule and queue all posts
    // -----------------------------------------------------------------------
    log(SOURCE, 'Step 3/4: Scheduling and queuing posts...');

    let queuedCount = 0;

    for (const post of postsWithImages) {
      try {
        // Calculate the full ISO timestamp for this post's scheduled time
        const scheduledAt = getScheduledDate(post.scheduled_day, post.scheduled_time);

        const row = {
          id: uuidv4(),
          platform: post.platform,
          content_text: post.content_text,
          image_url: post.resolvedImageUrl || '',
          scheduled_at: scheduledAt,
          posted: 'FALSE',
          posted_at: '',
        };

        await appendRow('content_queue', row);
        queuedCount++;

        log(SOURCE, `Queued: ${post.platform} post for ${post.scheduled_day} at ${post.scheduled_time} (${scheduledAt})`);
      } catch (err) {
        console.error(`[${SOURCE}] Failed to queue ${post.platform} post (${post.scheduled_day}):`, err);
        await sendAlert(`[Content] Failed to queue ${post.platform} post for ${post.scheduled_day}: ${err.message}`);
      }
    }

    // -----------------------------------------------------------------------
    // Summary
    // -----------------------------------------------------------------------
    const duration = Date.now() - startTime;
    log(SOURCE, `Content generation agent completed`, {
      posts_generated: posts.length,
      images_attempted: imageAttempts,
      images_succeeded: imageSuccesses,
      posts_queued: queuedCount,
      duration_ms: duration,
    });
  } catch (err) {
    console.error(`[${SOURCE}] Content agent fatal error:`, err);
    await sendAlert(`[Content] Fatal error: ${err.message}`);
  }
}

module.exports = { run };
