// The 30 Nov / 1 Dec 405 outage: the version must come from WhatsApp's own page,
// never only from the stale Baileys repo file.
const test = require("node:test");
const assert = require("node:assert");
const { resolveWaVersion, reconnectDelayMs, parseVersion } = require("../utils/waVersion");

const stale = [2, 3000, 1043857760], live = [2, 3000, 1056653580];
const fake = (o = {}) => ({
  fetchLatestWaWebVersion: async () => { if (o.pageThrows) throw new Error("x"); return o.page || { version: live, isLatest: true }; },
  fetchLatestBaileysVersion: async () => { if (o.fileThrows) throw new Error("x"); return { version: stale, isLatest: true }; }
});

test("WhatsApp's own page wins over the Baileys file", async () => {
  delete process.env.WA_VERSION;
  assert.deepStrictEqual(await resolveWaVersion(fake()), { version: live, source: "whatsapp" });
});
test("WA_VERSION env pins it; a malformed one is ignored", async () => {
  process.env.WA_VERSION = "2.3000.1111111111";
  assert.deepStrictEqual(await resolveWaVersion(fake()), { version: [2, 3000, 1111111111], source: "env" });
  process.env.WA_VERSION = "latest";
  assert.strictEqual((await resolveWaVersion(fake())).source, "whatsapp");
  delete process.env.WA_VERSION;
});
test("page not parsed or down -> Baileys file -> default, never throws", async () => {
  assert.strictEqual((await resolveWaVersion(fake({ page: { version: stale, isLatest: false } }))).source, "baileys");
  assert.strictEqual((await resolveWaVersion(fake({ pageThrows: true }))).source, "baileys");
  assert.deepStrictEqual(await resolveWaVersion(fake({ pageThrows: true, fileThrows: true })), { version: undefined, source: "default" });
});
test("reconnect backoff 5 s doubling to 5 min", () => {
  assert.deepStrictEqual([1, 2, 3, 7, 50].map(reconnectDelayMs), [5000, 10000, 20000, 300000, 300000]);
  assert.deepStrictEqual(parseVersion("2.3000.5"), [2, 3000, 5]);
});
test("index.js no longer calls fetchLatestBaileysVersion directly", () => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "..", "index.js"), "utf8");
  assert.ok(!/fetchLatestBaileysVersion/.test(src));
  assert.ok(/resolveWaVersion\(\)/.test(src));
});
