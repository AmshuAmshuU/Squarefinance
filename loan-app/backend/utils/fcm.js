// Sends notifications to the customer APP (Android) through Firebase Cloud Messaging.
// The Firebase server key is a Render "Secret File" (/etc/secrets/firebase-service-account.json); for a local
// test run, FIREBASE_SERVICE_ACCOUNT_FILE can point to a copy kept outside the code. Never commit the key.
const fs = require("fs");

let messaging = null;
let initError = null;

const keyPath = () => process.env.FIREBASE_SERVICE_ACCOUNT_FILE || "/etc/secrets/firebase-service-account.json";

function getMessaging() {
  if (messaging || initError) return messaging;
  try {
    const path = keyPath();
    if (!fs.existsSync(path)) {
      initError = "Firebase key file not found on the server";
      return null;
    }
    const { initializeApp, getApps, cert } = require("firebase-admin/app");
    const { getMessaging: messagingFor } = require("firebase-admin/messaging");
    const credentials = JSON.parse(fs.readFileSync(path, "utf8"));
    const app = getApps().length ? getApps()[0] : initializeApp({ credential: cert(credentials) });
    messaging = messagingFor(app);
  } catch (err) {
    initError = err.message || "Could not start Firebase";
    console.error("Firebase init failed:", initError);
  }
  return messaging;
}

const isConfigured = () => !!getMessaging();

// Sends one notification to several phones. Returns { sent, failed, deadTokens } - dead tokens are
// phones where the app was uninstalled (or the ID changed); the caller removes them.
async function sendToTokens(tokens, { title, body, data = {} }) {
  const m = getMessaging();
  if (!m) throw new Error(initError || "Notifications are not set up on the server");
  if (!tokens.length) return { sent: 0, failed: 0, deadTokens: [] };
  const res = await m.sendEachForMulticast({
    tokens,
    notification: { title, body },
    data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])),
    android: { priority: "high", notification: { sound: "default" } },
  });
  const deadTokens = [];
  res.responses.forEach((r, i) => {
    const code = r.error?.code || "";
    if (!r.success && /registration-token-not-registered|invalid-registration-token|invalid-argument/.test(code)) deadTokens.push(tokens[i]);
  });
  return { sent: res.successCount, failed: res.failureCount, deadTokens };
}

// A SILENT data message (no notification shown) - used for "Locate now": it wakes the app on the phone even
// when it is closed, and the app reports its location. High priority so it is delivered at once.
async function sendDataToTokens(tokens, data, { priority = "high" } = {}) {
  const m = getMessaging();
  if (!m) throw new Error(initError || "Notifications are not set up on the server");
  if (!tokens.length) return { sent: 0, failed: 0, deadTokens: [] };
  const res = await m.sendEachForMulticast({
    tokens,
    data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])),
    android: { priority, ttl: 120 * 1000 },
  });
  const deadTokens = [];
  res.responses.forEach((r, i) => {
    const code = r.error?.code || "";
    if (!r.success && /registration-token-not-registered|invalid-registration-token|invalid-argument/.test(code)) deadTokens.push(tokens[i]);
  });
  return { sent: res.successCount, failed: res.failureCount, deadTokens };
}

module.exports = { isConfigured, sendToTokens, sendDataToTokens };
