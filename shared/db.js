// shared/db.js — Google Sheets & Drive database abstraction layer
// CommonJS only
//
// This is the KEY FILE in the entire project. Every agent reads and writes
// data exclusively through the functions exported here. No agent should ever
// call Composio Sheets/Drive actions directly.
//
// Why this matters:
//   1. Centralised write queue prevents concurrent write corruption in Sheets.
//   2. When we migrate to Supabase (~300-500 users), we rewrite ONLY this file.
//      All agents stay identical because the exported function signatures don't change.
//
// Dependencies:
//   - shared/composio.js  → execute(entityId, toolName, params)
//   - shared/logger.js    → log(), error(), warn()
//   - shared/alert.js     → sendAlert(message)
//   - process.env.SHEETS_DB_ID        → Google Spreadsheet ID
//   - process.env.DRIVE_ROOT_ID       → Root Google Drive folder ID
//   - process.env.COMPOSIO_USER_GAPPS → Composio entityId for all Google operations

const { execute } = require('./composio');
const logger = require('./logger');
const { sendAlert } = require('./alert');

// ---------------------------------------------------------------------------
// Config — pulled from environment variables
// ---------------------------------------------------------------------------

const SPREADSHEET_ID = process.env.SHEETS_DB_ID;
const DRIVE_ROOT_ID = process.env.DRIVE_ROOT_ID;
const ENTITY_ID = process.env.COMPOSIO_USER_GAPPS;

// ---------------------------------------------------------------------------
// Write queue — serialises all write operations
// ---------------------------------------------------------------------------

let writeQueue = Promise.resolve();

function queueWrite(fn) {
  writeQueue = writeQueue.then(fn).catch(err => {
    logger.error('db', 'Write queue error', err);
    throw err;
  });
  return writeQueue;
}

// ---------------------------------------------------------------------------
// Helper: columnToLetter
// ---------------------------------------------------------------------------
// Converts a 0-based column index to a Sheets column letter.
// 0 → 'A', 1 → 'B', ... 25 → 'Z', 26 → 'AA', 27 → 'AB', etc.

function columnToLetter(colIndex) {
  let letter = '';
  let idx = colIndex;
  while (idx >= 0) {
    letter = String.fromCharCode((idx % 26) + 65) + letter;
    idx = Math.floor(idx / 26) - 1;
  }
  return letter;
}

// ---------------------------------------------------------------------------
// readSheet(tabName)
// ---------------------------------------------------------------------------
// Reads an entire tab and returns an array of plain objects.
// Row 1 = headers, remaining rows = data objects keyed by header names.
// Returns [] if the tab is empty or has only a header row.

async function readSheet(tabName) {
  try {
    logger.log('db', `Reading sheet tab: ${tabName}`);

    const result = await execute(ENTITY_ID, 'GOOGLESHEETS_BATCH_GET', {
      spreadsheet_id: SPREADSHEET_ID,
      ranges: [tabName],
      majorDimension: 'ROWS',
    });

    // Extract values from response — handle multiple response shapes
    const valueRanges = result?.valueRanges || [];
    const values = valueRanges[0]?.values || result?.values || [];

    if (!values || values.length === 0) {
      logger.warn('db', `Sheet "${tabName}" returned no data`);
      return [];
    }

    const headers = values[0];
    const rows = values.slice(1);

    const objects = rows.map(row => {
      const obj = {};
      headers.forEach((header, i) => {
        obj[header] = row[i] !== undefined ? row[i] : '';
      });
      return obj;
    });

    logger.log('db', `Read ${objects.length} row(s) from "${tabName}"`);
    return objects;
  } catch (err) {
    logger.error('db', `Failed to read sheet "${tabName}"`, err.message);
    sendAlert(`db.readSheet("${tabName}") failed: ${err.message}`);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// appendRow(tabName, rowObject)
// ---------------------------------------------------------------------------
// Appends a single row to the bottom of the given tab. Wrapped in queueWrite.
// Returns the 1-indexed row number that was written.

async function appendRow(tabName, rowObject) {
  return queueWrite(async () => {
    try {
      logger.log('db', `Appending row to "${tabName}"`, Object.keys(rowObject));

      // Read current sheet to get headers and row count
      const result = await execute(ENTITY_ID, 'GOOGLESHEETS_BATCH_GET', {
        spreadsheet_id: SPREADSHEET_ID,
        ranges: [tabName],
        majorDimension: 'ROWS',
      });

      const valueRanges = result?.valueRanges || [];
      const values = valueRanges[0]?.values || result?.values || [];

      if (!values || values.length === 0) {
        throw new Error(`Sheet "${tabName}" has no headers — cannot append`);
      }

      const headers = values[0];
      const nextRow = values.length + 1;

      // Build row array mapping headers to values
      const rowArray = headers.map(header => {
        const val = rowObject[header];
        return val !== undefined && val !== null ? String(val) : '';
      });

      // Write the row at the correct position
      await execute(ENTITY_ID, 'GOOGLESHEETS_BATCH_UPDATE', {
        spreadsheet_id: SPREADSHEET_ID,
        sheet_name: tabName,
        first_cell_location: `A${nextRow}`,
        values: [rowArray],
        valueInputOption: 'RAW',
      });

      logger.log('db', `Appended row ${nextRow} to "${tabName}"`);
      return nextRow;
    } catch (err) {
      logger.error('db', `Failed to append row to "${tabName}"`, err.message);
      sendAlert(`db.appendRow("${tabName}") failed: ${err.message}`);
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// updateRow(tabName, rowNumber, updates)
// ---------------------------------------------------------------------------
// Updates specific cells in an existing row. rowNumber is 1-indexed.
// Only specified fields are overwritten. Wrapped in queueWrite.

async function updateRow(tabName, rowNumber, updates) {
  return queueWrite(async () => {
    try {
      logger.log('db', `Updating row ${rowNumber} in "${tabName}"`, Object.keys(updates));

      // Read header row to map field names to column letters
      const result = await execute(ENTITY_ID, 'GOOGLESHEETS_BATCH_GET', {
        spreadsheet_id: SPREADSHEET_ID,
        ranges: [`${tabName}!1:1`],
        majorDimension: 'ROWS',
      });

      const valueRanges = result?.valueRanges || [];
      const values = valueRanges[0]?.values || result?.values || [];

      if (!values || values.length === 0) {
        throw new Error(`Sheet "${tabName}" has no headers — cannot update`);
      }

      const headers = values[0];

      // Build update entries
      const updateEntries = [];
      for (const [field, value] of Object.entries(updates)) {
        const colIndex = headers.indexOf(field);
        if (colIndex === -1) {
          logger.warn('db', `updateRow: field "${field}" not found in "${tabName}" headers — skipping`);
          continue;
        }
        updateEntries.push({ colIndex, colLetter: columnToLetter(colIndex), value });
      }

      if (updateEntries.length === 0) {
        logger.warn('db', `updateRow: no valid fields to update in "${tabName}" row ${rowNumber}`);
        return;
      }

      // BATCH_UPDATE only supports one range per call, so write each field separately
      for (const entry of updateEntries) {
        await execute(ENTITY_ID, 'GOOGLESHEETS_BATCH_UPDATE', {
          spreadsheet_id: SPREADSHEET_ID,
          sheet_name: tabName,
          first_cell_location: `${entry.colLetter}${rowNumber}`,
          values: [[entry.value !== undefined && entry.value !== null ? String(entry.value) : '']],
          valueInputOption: 'RAW',
        });
      }

      logger.log('db', `Updated ${requests.length} field(s) in "${tabName}" row ${rowNumber}`);
    } catch (err) {
      logger.error('db', `Failed to update row ${rowNumber} in "${tabName}"`, err.message);
      sendAlert(`db.updateRow("${tabName}", ${rowNumber}) failed: ${err.message}`);
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// findRow(tabName, field, value)
// ---------------------------------------------------------------------------
// Returns { row, rowNumber } for the first match, or null.

async function findRow(tabName, field, value) {
  try {
    const rows = await readSheet(tabName);
    for (let i = 0; i < rows.length; i++) {
      if (rows[i][field] === value) {
        return { row: rows[i], rowNumber: i + 2 };
      }
    }
    return null;
  } catch (err) {
    logger.error('db', `findRow("${tabName}", "${field}", "${value}") failed`, err.message);
    sendAlert(`db.findRow("${tabName}", "${field}") failed: ${err.message}`);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// findRows(tabName, field, value)
// ---------------------------------------------------------------------------
// Returns array of { row, rowNumber } for all matches.

async function findRows(tabName, field, value) {
  try {
    const rows = await readSheet(tabName);
    const matches = [];
    for (let i = 0; i < rows.length; i++) {
      if (rows[i][field] === value) {
        matches.push({ row: rows[i], rowNumber: i + 2 });
      }
    }
    return matches;
  } catch (err) {
    logger.error('db', `findRows("${tabName}", "${field}", "${value}") failed`, err.message);
    sendAlert(`db.findRows("${tabName}", "${field}") failed: ${err.message}`);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// uploadFile(localPath, fileName, parentFolderId)
// ---------------------------------------------------------------------------
// Uploads a local file to Google Drive. Returns { file_id, file_url }.

async function uploadFile(localPath, fileName, parentFolderId) {
  try {
    const folderId = parentFolderId || DRIVE_ROOT_ID;
    logger.log('db', `Uploading file "${fileName}" to Drive folder ${folderId}`);

    const result = await execute(ENTITY_ID, 'GOOGLEDRIVE_UPLOAD_FILE', {
      file_path: localPath,
      file_name: fileName,
      parent_folder_id: folderId,
    });

    const fileId = result?.file_id || result?.id;
    const fileUrl = result?.file_url || result?.webViewLink
      || `https://drive.google.com/file/d/${fileId}/view`;

    logger.log('db', `Uploaded "${fileName}" — file_id: ${fileId}`);
    return { file_id: fileId, file_url: fileUrl };
  } catch (err) {
    logger.error('db', `Failed to upload file "${fileName}"`, err.message);
    sendAlert(`db.uploadFile("${fileName}") failed: ${err.message}`);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// createFolder(folderName, parentFolderId)
// ---------------------------------------------------------------------------
// Creates a new folder in Google Drive. Returns the folder_id.

async function createFolder(folderName, parentFolderId) {
  try {
    const parentId = parentFolderId || DRIVE_ROOT_ID;
    logger.log('db', `Creating Drive folder "${folderName}" in parent ${parentId}`);

    const result = await execute(ENTITY_ID, 'GOOGLEDRIVE_CREATE_FOLDER', {
      folder_name: folderName,
      parent_folder_id: parentId,
    });

    const folderId = result?.folder_id || result?.id;
    logger.log('db', `Created folder "${folderName}" — folder_id: ${folderId}`);
    return folderId;
  } catch (err) {
    logger.error('db', `Failed to create folder "${folderName}"`, err.message);
    sendAlert(`db.createFolder("${folderName}") failed: ${err.message}`);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  readSheet,
  appendRow,
  updateRow,
  findRow,
  findRows,
  uploadFile,
  createFolder,
  columnToLetter,
};
