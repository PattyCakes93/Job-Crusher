// shared/composio.js — Composio tool execution via direct HTTP
// Uses the REST API directly because the SDK has issues passing entityId
// CommonJS only

const https = require('https');
const logger = require('./logger');
const { sendAlert } = require('./alert');

const COMPOSIO_API_KEY = process.env.COMPOSIO_API_KEY;
const COMPOSIO_BASE = 'backend.composio.dev';

/**
 * Make an HTTPS request and return parsed JSON response.
 */
function httpRequest(method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const opts = {
      hostname: COMPOSIO_BASE,
      path,
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': COMPOSIO_API_KEY,
      },
    };
    if (payload) {
      opts.headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = https.request(opts, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (res.statusCode >= 400) {
            const errMsg = parsed.error?.message || `HTTP ${res.statusCode}`;
            reject(new Error(errMsg));
          } else {
            resolve(parsed);
          }
        } catch (e) {
          reject(new Error(`Failed to parse response: ${data.substring(0, 200)}`));
        }
      });
    });

    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * Execute a Composio tool for a given entity.
 * @param {string} entityId - The entity (user) ID in Composio
 * @param {string} toolName - Tool slug, e.g. 'GOOGLESHEETS_BATCH_GET'
 * @param {object} params - Tool-specific parameters
 * @returns {object} - The response data from Composio
 */
async function execute(entityId, toolName, params) {
  try {
    logger.log('composio', `Executing ${toolName} for entity ${entityId}`, params);

    const result = await httpRequest('POST', `/api/v3/tools/execute/${toolName}`, {
      arguments: params,
      entity_id: entityId,
    });

    if (result.error) {
      throw new Error(result.error);
    }

    logger.log('composio', `${toolName} succeeded for entity ${entityId}`);
    return result.data || result;
  } catch (err) {
    console.error(`[composio] execute error (${toolName}):`, err.message);
    logger.error('composio', `${toolName} failed for entity ${entityId}`, {
      error: err.message,
    });
    await sendAlert(`[Composio] ${toolName} failed for ${entityId}: ${err.message}`);
    throw err;
  }
}

/**
 * List connected accounts (useful for debugging).
 */
async function listConnectedAccounts() {
  return httpRequest('GET', '/api/v1/connectedAccounts?showActiveOnly=true');
}

module.exports = { execute, listConnectedAccounts };
