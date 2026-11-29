// Google Sheet store (cfg.SHEET_ID).
//   Sellers   one row per number that messaged the bot: answers and status
//   Messages  every DM both ways (batched appends)
// Sellers is read once at boot and written through after that; runtime reads
// never hit the API. Hand edits are picked up on restart.
//
// Without SHEET_ID / credentials (or in tests) it runs in memory only.

const SELLERS = "Sellers";
const MESSAGES = "Messages";

const HEADER = [
  "first_seen", "number", "whatsapp_name", "language", "shop_name", "owner_name",
  "area", "category", "home_delivery", "whatsapp_orders", "status", "source",
  "completed_at", "alerted", "notes", "updated_at", "gst", "email", "reach", "nudged"
];
const MSG_HEADER = ["time", "number", "direction", "text"];

const cache = new Map();   // number -> record
const chains = new Map();  // number -> promise: writes for one row never overlap
let api = null;
let sheetId = null;
let msgBuffer = [];
let flushTimer = null;

const tab = t => `'${t}'`;
const col = n => String.fromCharCode(64 + n);

function istStamp(ms = Date.now()) {
  return new Date(ms + 5.5 * 3600e3).toISOString().replace("T", " ").slice(0, 16);
}

async function ensureTab(meta, title, header) {
  if (!meta.data.sheets.some(s => s.properties.title === title)) {
    await api.spreadsheets.batchUpdate({
      spreadsheetId: sheetId,
      requestBody: { requests: [{ addSheet: { properties: { title } } }] }
    });
  }
  await api.spreadsheets.values.update({
    spreadsheetId: sheetId, range: `${tab(title)}!A1`,
    valueInputOption: "RAW", requestBody: { values: [header] }
  });
}

// opts.api: a fake Sheets API for tests. opts.memory: no sheet at all.
async function init(opts = {}) {
  cache.clear();
  if (opts.memory) { api = null; return; }
  const cfg = require("../config");
  sheetId = opts.sheetId || cfg.SHEET_ID;
  if (opts.api) {
    api = opts.api;
  } else {
    const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    if (!raw || !sheetId) {
      console.warn("[sheets] SHEET_ID or GOOGLE_SERVICE_ACCOUNT_JSON missing: running in memory only");
      api = null;
      return;
    }
    const { google } = require("googleapis");
    const auth = new google.auth.GoogleAuth({
      credentials: JSON.parse(raw),
      scopes: ["https://www.googleapis.com/auth/spreadsheets"]
    });
    api = google.sheets({ version: "v4", auth });
  }
  const meta = await api.spreadsheets.get({ spreadsheetId: sheetId });
  await ensureTab(meta, SELLERS, HEADER);
  await ensureTab(meta, MESSAGES, MSG_HEADER);
  const res = await api.spreadsheets.values.get({
    spreadsheetId: sheetId, range: `${tab(SELLERS)}!A2:${col(HEADER.length)}`
  });
  (res.data.values || []).forEach((r, i) => {
    const rec = {};
    HEADER.forEach((h, j) => (rec[h] = r[j] || ""));
    rec.number = String(rec.number).replace(/\D/g, "");
    rec.rowIndex = i + 2;
    if (rec.number) cache.set(rec.number, rec);
  });
  console.log(`[sheets] loaded ${cache.size} sellers`);
}

function get(number) { return cache.get(number) || null; }
function all() { return [...cache.values()]; }

// Merge patch into the record and write the whole row. Resolves when written.
function upsert(number, patch) {
  const prev = cache.get(number);
  const rec = { ...(prev || { first_seen: istStamp(), number }), ...patch, updated_at: istStamp() };
  cache.set(number, rec);
  const run = (chains.get(number) || Promise.resolve()).then(() => writeRow(rec)).catch(e =>
    console.error(`[sheets] write failed for ${number}:`, e.message));
  chains.set(number, run);
  return run.then(() => rec);
}

async function writeRow(rec) {
  if (!api) return;
  // Numbers as text, so the sheet never shows 9.19522E+11.
  const row = HEADER.map(h => (h === "number" ? `'${rec.number}` : rec[h] === undefined ? "" : String(rec[h])));
  if (rec.rowIndex) {
    await api.spreadsheets.values.update({
      spreadsheetId: sheetId, range: `${tab(SELLERS)}!A${rec.rowIndex}`,
      valueInputOption: "USER_ENTERED", requestBody: { values: [row] }
    });
  } else {
    const res = await api.spreadsheets.values.append({
      spreadsheetId: sheetId, range: `${tab(SELLERS)}!A1`,
      valueInputOption: "USER_ENTERED", insertDataOption: "INSERT_ROWS",
      requestBody: { values: [row] }
    });
    const m = /![A-Z]+(\d+)/.exec(res.data.updates?.updatedRange || "");
    if (m) rec.rowIndex = Number(m[1]);
  }
}

function logMessage(number, direction, text) {
  msgBuffer.push([istStamp(), `'${number}`, direction, String(text || "").slice(0, 2000)]);
  if (!api) { msgBuffer = []; return; }
  if (!flushTimer) {
    flushTimer = setTimeout(flush, 5000);
    if (flushTimer.unref) flushTimer.unref();
  }
}

async function flush() {
  flushTimer = null;
  const rows = msgBuffer;
  msgBuffer = [];
  if (!rows.length || !api) return;
  try {
    await api.spreadsheets.values.append({
      spreadsheetId: sheetId, range: `${tab(MESSAGES)}!A1`,
      valueInputOption: "USER_ENTERED", insertDataOption: "INSERT_ROWS",
      requestBody: { values: rows }
    });
  } catch (e) {
    console.error("[sheets] message log failed:", e.message);
  }
}

const connected = () => !!api;

// "2026-11-29 7:52" or "2026-11-29 07:52" (the Sheet drops the leading zero) -> ms
function parseStamp(v) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})/.exec(String(v || "").trim());
  if (!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - 5.5 * 3600e3;
}

module.exports = { parseStamp, connected, init, get, all, upsert, logMessage, flush, istStamp, HEADER };
