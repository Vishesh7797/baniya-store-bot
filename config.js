// Baniya Store seller bot: settings. All times are IST.

function on(v) { return /^(true|1|yes|on)$/i.test(String(v || "").trim()); }

module.exports = {
  // The bot's own WhatsApp number. Lead alerts go to this number's
  // "Message yourself" chat (Vishesh, 27 Nov 2026: "lead alerts only on
  // the 9522072727").
  BOT_PHONE: (process.env.BOT_PHONE || "919522072727").replace(/\D/g, ""),

  // Extra numbers that also get every alert (comma-separated, full digits
  // with 91). Empty by default.
  ALERT_NUMBERS: (process.env.ALERT_NUMBERS || "")
    .split(",").map(s => s.replace(/\D/g, "")).filter(s => s.length >= 11),

  // The Google Sheet with the Sellers and Messages tabs.
  SHEET_ID: process.env.SHEET_ID || "1G_tW2-mQSZbOQYr2NE_us4g3VmI6RhLBbQmHfuy7QyM",

  SITE: "baniya.store",

  // Someone who stops answering halfway is reported as a partial lead
  // after this long (they may still finish later).
  PARTIAL_AFTER_MS: 2 * 60 * 60 * 1000,
  // Someone who got the welcome but never answered yes/no gets one reminder
  // after this long, only between 9 AM and 9 PM India time.
  NUDGE_AFTER_MS: 2 * 60 * 60 * 1000,
  NUDGE_HOURS: [9, 21],
  // After sign-up, a later message gets the "team will call" line at most
  // this often (the alert goes every time).
  DONE_REPLY_EVERY_MS: 6 * 60 * 60 * 1000,
  // An ad click arrives without its text; wait this long for the text
  // before starting the chat anyway.
  PLACEHOLDER_WAIT_MS: 8000,

  // DRY_RUN=true: log replies to the Messages tab, send nothing.
  dryRun: () => on(process.env.DRY_RUN)
};
