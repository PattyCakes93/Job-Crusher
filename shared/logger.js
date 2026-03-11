// shared/logger.js — Dual logging: console + file
// CommonJS only

const fs = require('fs');
const path = require('path');

const LOGS_DIR = path.join(__dirname, '..', 'logs');
const LOG_FILE = path.join(LOGS_DIR, 'brain.log');

// Ensure logs directory exists
if (!fs.existsSync(LOGS_DIR)) {
  fs.mkdirSync(LOGS_DIR, { recursive: true });
}

function formatEntry(level, source, message, data) {
  const timestamp = new Date().toISOString();
  let entry = `[${timestamp}] [${level}] [${source}] ${message}`;
  if (data !== undefined && data !== null) {
    try {
      entry += ' ' + JSON.stringify(data);
    } catch (_) {
      entry += ' [unserializable data]';
    }
  }
  return entry;
}

function writeToFile(entry) {
  try {
    fs.appendFileSync(LOG_FILE, entry + '\n', 'utf8');
  } catch (err) {
    // If file write fails, at least surface it on stderr
    console.error('[LOGGER] Failed to write to log file:', err.message);
  }
}

function log(source, message, data) {
  const entry = formatEntry('INFO', source, message, data);
  console.log(entry);
  writeToFile(entry);
}

function error(source, message, data) {
  const entry = formatEntry('ERROR', source, message, data);
  console.error(entry);
  writeToFile(entry);
}

function warn(source, message, data) {
  const entry = formatEntry('WARN', source, message, data);
  console.warn(entry);
  writeToFile(entry);
}

module.exports = { log, error, warn };
