// Small switches that survive restarts: /data/state.json (next to AUTH_DIR).

const fs = require("fs");
const path = require("path");

let file = null;
let data = { paused: false };

function init(dir) {
  file = dir ? path.join(dir, "state.json") : null;
  try { if (file) data = { ...data, ...JSON.parse(fs.readFileSync(file, "utf8")) }; } catch {}
}
function save() {
  if (!file) return;
  try { fs.writeFileSync(file, JSON.stringify(data)); } catch (e) { console.error("[state]", e.message); }
}
const paused = () => !!data.paused;
function setPaused(v) { data.paused = !!v; save(); }
function _reset() { data = { paused: false }; file = null; }

module.exports = { init, paused, setPaused, _reset };
