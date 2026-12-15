// Watches the customer-app phones: turns changes in their reports into phone events, notices phones that went
// silent or had the app uninstalled, and alerts everyone (red banner + push) only for WATCHED loans' events and
// for "app uninstalled" on any loan. Never throws into the caller - a phone report must never fail because of this.
const PhoneState = require("../models/PhoneState");
const PhoneEvent = require("../models/PhoneEvent");
const PhoneWatch = require("../models/PhoneWatch");
const CustomerDevice = require("../models/CustomerDevice");
const User = require("../models/User");
const fcm = require("./fcm");
const { MODELS } = require("./customerLocation");

const SILENT_AFTER_MS = (Number(process.env.PHONE_SILENT_HOURS) || 72) * 60 * 60 * 1000; // 3 days
const SWEEP_EVERY_MS = 30 * 60 * 1000;
// How often a phone reports its location by itself. Close watch ("For Seizing" loans and watched phones): every
// 30 minutes. Every other loan: every 6 hours. The app picks the number up from each report's answer.
const REPORT_INTERVAL_MIN = Number(process.env.PHONE_REPORT_INTERVAL_MIN) || 30;
const NORMAL_INTERVAL_MIN = Number(process.env.PHONE_NORMAL_INTERVAL_MIN) || 360;

const LABEL = {
  silent: "Phone silent for 3 days",
  back_online: "Phone back online",
  location_off: "Location turned off",
  location_on: "Location turned back on",
  permission_removed: "Location permission removed",
  permission_restored: "Location permission restored",
  sim_changed: "SIM card changed",
  sim_removed: "SIM card removed",
  restarted: "Phone restarted",
  uninstalled: "App uninstalled",
  reinstalled: "App installed again",
  watch_on: "Watching started",
  watch_off: "Watching stopped",
};

const loanInfo = async (loanModel, loanId) => {
  const entry = MODELS.find((m) => m.name === loanModel);
  if (!entry) return {};
  return (await entry.Model.findById(loanId).select("loanNumber customerName").lean()) || {};
};

const isWatched = async (loanModel, loanId) => !!(await PhoneWatch.exists({ loanModel, loanId, on: true }));

// The report rate this loan's phone should use. If anything goes wrong, err on the side of the faster rate.
async function intervalFor(loanModel, loanId, status) {
  try {
    if (status === "For Seizing" || (await isWatched(loanModel, loanId))) return REPORT_INTERVAL_MIN;
    return NORMAL_INTERVAL_MIN;
  } catch (err) {
    return REPORT_INTERVAL_MIN;
  }
}

// What the phone is told after every report / registration, and remembered so we know which phones still run slow.
async function settingsFor(loanModel, loanId, status) {
  const intervalMinutes = await intervalFor(loanModel, loanId, status);
  PhoneState.updateOne({ loanModel, loanId }, { $set: { intervalMin: intervalMinutes } }).catch(() => {});
  return { intervalMinutes };
}

// Silent "locate" wake-up: the phone reports at once and so learns its new (faster) rate from the answer.
async function wakeDevices(devices) {
  if (!devices.length || !fcm.isConfigured()) return 0;
  const requestId = require("crypto").randomBytes(8).toString("hex");
  let sent = 0;
  for (let i = 0; i < devices.length; i += 400) {
    const chunk = devices.slice(i, i + 400);
    const res = await fcm.sendDataToTokens(chunk.map((d) => d.fcmToken), { type: "locate", requestId });
    sent += res.sent;
    if (res.deadTokens.length) await CustomerDevice.deleteMany({ fcmToken: { $in: res.deadTokens } });
  }
  return sent;
}

// Watching just switched on: do not wait up to 6 hours for the phone's next report.
async function wakeLoan(loanModel, loanId) {
  try {
    await wakeDevices(await CustomerDevice.find({ loanModel, loanId }).select("fcmToken").lean());
  } catch (err) {
    console.error("Phone wake failed:", err.message);
  }
}

// Phones still on the 6-hour rate whose loan is now "For Seizing" or watched get one wake-up (at most one every 2 hours).
async function speedUpPhones() {
  const again = new Date(Date.now() - 2 * 60 * 60 * 1000);
  const slow = await PhoneState.find({
    intervalMin: { $gt: REPORT_INTERVAL_MIN },
    uninstalled: false,
    $or: [{ speedUpAskedAt: { $exists: false } }, { speedUpAskedAt: { $lt: again } }],
  }).select("loanModel loanId").lean();
  if (!slow.length) return 0;
  const watched = new Set((await PhoneWatch.find({ on: true }).select("loanModel loanId").lean()).map((w) => `${w.loanModel}:${w.loanId}`));
  const need = [];
  for (const st of slow) {
    let hot = watched.has(`${st.loanModel}:${st.loanId}`);
    if (!hot) {
      const entry = MODELS.find((m) => m.name === st.loanModel);
      const loan = entry ? await entry.Model.findById(st.loanId).select("status").lean() : null;
      hot = loan?.status === "For Seizing";
    }
    if (hot) need.push(st);
  }
  if (!need.length) return 0;
  const devices = await CustomerDevice.find({ $or: need.map((n) => ({ loanModel: n.loanModel, loanId: n.loanId })) }).select("fcmToken").lean();
  const sent = await wakeDevices(devices);
  await PhoneState.updateMany({ _id: { $in: need.map((n) => n._id) } }, { $set: { speedUpAskedAt: new Date() } });
  console.log(`[Phone speed-up] ${need.length} loan(s) now on close watch, ${sent} phone(s) woken`);
  return need.length;
}

// Push + live update to every active staff member for an alerting event.
const alertEveryone = async (ev) => {
  try {
    const { sendPushToUser } = require("../controllers/pushController");
    let io = null;
    try { io = require("./socket").getIO(); } catch (e) { /* no socket (scripts) */ }
    const users = await User.find({ isActive: { $ne: false } }).select("_id").lean();
    const red = ev.type === "uninstalled";
    for (const u of users) {
      if (io) io.to(String(u._id)).emit("phone_alert", { id: String(ev._id) });
      sendPushToUser(u._id, {
        title: `${red ? "📵" : "⚠️"} ${LABEL[ev.type] || ev.type} - ${ev.loanNumber || "loan"}`,
        message: `${ev.customerName || "Customer"}${ev.detail ? ` · ${ev.detail}` : ""}. Tap to open.`,
        url: "/admin/phone-health",
        urgent: true,
        tag: `phone-${ev.loanId}`,
      }).catch(() => {});
    }
  } catch (err) {
    console.error("Phone alert push failed:", err.message);
  }
};

async function recordEvent({ loanModel, loanId, type, detail, by, forceAlert }) {
  try {
    const info = await loanInfo(loanModel, loanId);
    const alert = forceAlert === false ? false : type === "uninstalled" || (!type.startsWith("watch_") && (await isWatched(loanModel, loanId)));
    const ev = await PhoneEvent.create({ loanModel, loanId, loanNumber: info.loanNumber, customerName: info.customerName, type, detail, by, alert });
    if (alert) alertEveryone(ev);
    return ev;
  } catch (err) {
    console.error("Phone event failed:", err.message);
    return null;
  }
}

const fmt = (d) => new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", hour12: true });

// A report arrived from the phone: compare with what we knew and record what changed.
async function applyReport(loanModel, loanId, r) {
  try {
    const now = new Date();
    const next = {
      lastReportAt: now,
      silent: false,
      uninstalled: false,
      ...(typeof r.locationOn === "boolean" ? { locationOn: r.locationOn } : {}),
      ...(r.permission ? { permission: r.permission } : {}),
      ...(r.simSig != null ? { simSig: r.simSig, simCount: r.simCount, carrier: r.carrier } : {}),
      ...(r.bootAt ? { bootAt: r.bootAt } : {}),
      ...(r.battery != null ? { battery: r.battery } : {}),
      ...(r.appVersion ? { appVersion: r.appVersion } : {}),
      ...(r.deviceModel ? { deviceModel: r.deviceModel } : {}),
    };
    // One atomic step: write the new state AND get back the state just before it. Reports that arrive at the
    // same moment are queued by MongoDB, so each sees the previous one's state - no change is recorded twice.
    const prev = await PhoneState.findOneAndUpdate({ loanModel, loanId }, { $set: next }, { upsert: true, new: false }).lean();
    if (!prev) return; // first report ever: nothing to compare

    const events = [];
    if (prev.uninstalled) events.push(["reinstalled", null]);
    else if (prev.silent && prev.lastReportAt) events.push(["back_online", `silent since ${fmt(prev.lastReportAt)}`]);
    if (typeof r.locationOn === "boolean" && typeof prev.locationOn === "boolean" && r.locationOn !== prev.locationOn) {
      events.push([r.locationOn ? "location_on" : "location_off", null]);
    }
    if (r.permission && prev.permission && r.permission !== prev.permission) {
      if (prev.permission === "always") events.push(["permission_removed", r.permission === "none" ? "no location access" : "only while the app is open"]);
      else if (r.permission === "always") events.push(["permission_restored", null]);
    }
    if (r.simSig != null && prev.simSig != null && r.simSig !== prev.simSig) {
      if (!r.simCount) events.push(["sim_removed", prev.carrier ? `was ${prev.carrier}` : null]);
      else events.push(["sim_changed", [prev.carrier, r.carrier].every(Boolean) ? `${prev.carrier} → ${r.carrier}` : r.carrier || null]);
    }
    if (r.bootAt && prev.bootAt && Math.abs(new Date(r.bootAt) - new Date(prev.bootAt)) > 2 * 60 * 1000) {
      events.push(["restarted", `switched on at ${fmt(r.bootAt)}`]);
    }
    for (const [type, detail] of events) await recordEvent({ loanModel, loanId, type, detail });
  } catch (err) {
    console.error("Phone report check failed:", err.message);
  }
}

// The app (re)registered its notification ID: if we had marked it uninstalled, it is back.
async function onRegistered(loanModel, loanId) {
  try {
    // Only the request that actually flips "uninstalled" back records the event (a report arriving at the
    // same moment may have done it already).
    const was = await PhoneState.findOneAndUpdate({ loanModel, loanId, uninstalled: true }, { $set: { uninstalled: false, silent: false, lastReportAt: new Date() } }).lean();
    if (was) await recordEvent({ loanModel, loanId, type: "reinstalled" });
  } catch (err) {
    console.error("Phone register check failed:", err.message);
  }
}

// Every 30 minutes at most (started by any phone report or staff screen): phones silent for 3 days, and a quiet
// Firebase check that tells us which phones no longer have the app.
let lastSweep = 0;
let sweeping = false;
async function sweep() {
  if (sweeping) return;
  sweeping = true;
  lastSweep = Date.now();
  try {
    const cutoff = new Date(Date.now() - SILENT_AFTER_MS);
    const quiet = await PhoneState.find({ silent: false, uninstalled: false, lastReportAt: { $lt: cutoff } }).lean();
    for (const st of quiet) {
      const flipped = await PhoneState.findOneAndUpdate({ _id: st._id, silent: false }, { $set: { silent: true } }).lean();
      if (!flipped) continue;
      await recordEvent({ loanModel: st.loanModel, loanId: st.loanId, type: "silent", detail: `last report ${fmt(st.lastReportAt)}` });
    }

    if (fcm.isConfigured()) {
      const devices = await CustomerDevice.find({}).select("fcmToken loanModel loanId").lean();
      for (let i = 0; i < devices.length; i += 400) {
        const chunk = devices.slice(i, i + 400);
        const res = await fcm.sendDataToTokens(chunk.map((d) => d.fcmToken), { type: "ping" }, { priority: "normal" });
        if (!res.deadTokens.length) continue;
        const dead = chunk.filter((d) => res.deadTokens.includes(d.fcmToken));
        await CustomerDevice.deleteMany({ fcmToken: { $in: res.deadTokens } });
        const loans = [...new Map(dead.map((d) => [`${d.loanModel}:${d.loanId}`, d])).values()];
        for (const d of loans) {
          const left = await CustomerDevice.countDocuments({ loanModel: d.loanModel, loanId: d.loanId });
          if (left) continue; // another phone of this loan still has the app (e.g. reinstalled: new ID)
          const before = await PhoneState.findOneAndUpdate({ loanModel: d.loanModel, loanId: d.loanId }, { $set: { uninstalled: true } }, { upsert: true }).lean();
          if (before?.uninstalled) continue;
          await recordEvent({ loanModel: d.loanModel, loanId: d.loanId, type: "uninstalled" });
        }
      }
    }
    await speedUpPhones();
  } catch (err) {
    console.error("Phone sweep failed:", err.message);
  } finally {
    sweeping = false;
  }
}
function maybeSweep() {
  if (Date.now() - lastSweep >= SWEEP_EVERY_MS) sweep();
}

module.exports = { LABEL, REPORT_INTERVAL_MIN, NORMAL_INTERVAL_MIN, intervalFor, settingsFor, wakeLoan, speedUpPhones, recordEvent, applyReport, onRegistered, sweep, maybeSweep, isWatched };
