"use client";
import React, { useEffect, useState } from "react";
import { useToast } from "../context/ToastContext";
import { useUI } from "../context/UIContext";
import { getCustomerAppLink, sendCustomerTestNotification } from "../services/location.service";
import PhoneLocation from "./PhoneLocation";
import PhoneWatchEvents from "./PhoneWatchEvents";
import PhoneContactsCalls from "./PhoneContactsCalls";

// Bottom of every loan page (all 4 loan types): the loan's permanent
// customer-app link, with Copy and "Send on WhatsApp". The WhatsApp button opens
// WhatsApp with the customer's number and the message already filled in - the
// staff member just presses send. The customer page behind the link comes
// in a later step. The link is made once when the loan is created and never changes.
const WHATSAPP_TEXT = (link) =>
  `Square Finance: open this link to see your loan EMI dates. Keep this message safe, do not forward it.\n\n${link}`;

const toWhatsAppNumber = (raw) => {
  const digits = String(raw || "").replace(/\D/g, "");
  return digits.length === 10 ? `91${digits}` : digits;
};

const CustomerAppLink = ({ loanModel, loanId }) => {
  const { showToast } = useToast();
  const { isDarkMode } = useUI();
  const [link, setLink] = useState("");
  const [numbers, setNumbers] = useState([]);
  const [lastOpen, setLastOpen] = useState(null);
  const [appDevices, setAppDevices] = useState([]);
  const [canSendTest, setCanSendTest] = useState(false);
  const [watch, setWatch] = useState(null);
  const [phoneState, setPhoneState] = useState(null);
  const [phoneData, setPhoneData] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [testing, setTesting] = useState(false);
  const [picked, setPicked] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!loanId) return undefined;
    getCustomerAppLink(loanModel, loanId)
      .then((d) => {
        if (cancelled) return;
        setLink(d?.link || "");
        setNumbers(d?.mobileNumbers || []);
        setLastOpen(d?.lastOpen || null);
        setAppDevices(d?.appDevices || []);
        setCanSendTest(!!d?.canSendTest);
        setWatch(d?.watch || null);
        setPhoneState(d?.phoneState || null);
        setPhoneData(d?.phoneData || null);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [loanModel, loanId, reloadKey]);

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      showToast("Customer link copied", "success");
    } catch {
      // Older phones / non-secure pages: fall back to selecting the text
      const el = document.getElementById("customer-app-link-text");
      if (el) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
      showToast("Press and hold the link to copy it", "info");
    }
  };

  const sendTest = async () => {
    setTesting(true);
    try {
      const res = await sendCustomerTestNotification(loanModel, loanId);
      showToast(res?.message || "Test notification sent", "success");
    } catch (err) {
      showToast(err.message || "Could not send the test notification", "error");
    } finally {
      setTesting(false);
    }
  };

  const sendOnWhatsApp = () => {
    if (!link) return;
    const to = toWhatsAppNumber(numbers[picked]);
    if (!to) {
      showToast("No mobile number on file for this loan", "error");
      return;
    }
    window.open(`https://wa.me/${to}?text=${encodeURIComponent(WHATSAPP_TEXT(link))}`, "_blank", "noopener,noreferrer");
  };

  const c = isDarkMode
    ? { card: "#1e293b", border: "rgba(255,255,255,0.12)", label: "#94a3b8", text: "#e2e8f0", btnBg: "rgba(59,130,246,0.2)", btnText: "#93c5fd", waBg: "rgba(16,185,129,0.2)", waText: "#6ee7b7", selBg: "#0f172a" }
    : { card: "#ffffff", border: "#e2e8f0", label: "#64748b", text: "#0f172a", btnBg: "#eff6ff", btnText: "#2563eb", waBg: "#ecfdf5", waText: "#047857", selBg: "#f8fafc" };

  const btn = { fontSize: 11, fontWeight: 800, padding: "9px 14px", borderRadius: 10, border: "none", cursor: link ? "pointer" : "not-allowed", opacity: link ? 1 : 0.5 };

  return (
    <div style={{ marginTop: 24, background: c.card, border: `1px solid ${c.border}`, borderRadius: 16, padding: "12px 14px" }}>
      <div style={{ fontSize: 10, fontWeight: 900, letterSpacing: "0.12em", textTransform: "uppercase", color: c.label, marginBottom: 8 }}>
        Customer app link
      </div>
      <div
        id="customer-app-link-text"
        style={{ fontSize: 12, fontWeight: 700, color: c.text, overflowWrap: "anywhere", wordBreak: "break-all", userSelect: "all", marginBottom: 10 }}
      >
        {link || (failed ? "Link not available for this loan" : "Loading…")}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <button type="button" onClick={copy} disabled={!link} style={{ ...btn, background: c.btnBg, color: c.btnText }}>
          Copy
        </button>
        <button
          type="button"
          onClick={sendOnWhatsApp}
          disabled={!link}
          style={{ ...btn, background: c.waBg, color: c.waText, display: "inline-flex", alignItems: "center", gap: 6 }}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M22 2 11 13" />
            <path d="M22 2 15 22l-4-9-9-4 20-7Z" />
          </svg>
          Send on WhatsApp
        </button>
        {numbers.length > 1 && (
          <select
            value={picked}
            onChange={(e) => setPicked(Number(e.target.value))}
            aria-label="Which mobile number"
            style={{ fontSize: 11, fontWeight: 700, padding: "8px 8px", borderRadius: 10, border: `1px solid ${c.border}`, background: c.selBg, color: c.text }}
          >
            {numbers.map((n, i) => (
              <option key={n + i} value={i}>{n}</option>
            ))}
          </select>
        )}
      </div>
      {link && (
        <div style={{ borderTop: `1px solid ${c.border}`, marginTop: 12, paddingTop: 10, fontSize: 12, lineHeight: 1.9, color: c.text }}>
          <div>
            <span style={{ color: c.label }}>Last opened: </span>
            {lastOpen
              ? new Date(lastOpen.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true })
              : "not opened yet"}
          </div>
          <div>
            <span style={{ color: c.label }}>App on phone: </span>
            {appDevices.length
              ? <span style={{ color: "#059669" }}>Yes{appDevices.length > 1 ? ` (${appDevices.length} phones)` : ""}{appDevices[0]?.model ? ` - ${appDevices[0].model}` : ""}</span>
              : "No"}
          </div>
          {(appDevices.length > 0 || phoneState) && (
            <PhoneWatchEvents loanModel={loanModel} loanId={loanId} c={c} watch={watch} phoneState={phoneState} canWatch={canSendTest} onChanged={() => setReloadKey((k) => k + 1)} />
          )}
          {appDevices.length > 0 && <PhoneLocation loanModel={loanModel} loanId={loanId} c={c} />}
          {canSendTest && <PhoneContactsCalls loanModel={loanModel} loanId={loanId} c={c} phoneData={phoneData} />}
          {canSendTest && appDevices.length > 0 && (
            <button
              type="button"
              onClick={sendTest}
              disabled={testing}
              style={{ ...btn, marginTop: 6, background: c.btnBg, color: c.btnText, cursor: testing ? "wait" : "pointer", opacity: testing ? 0.6 : 1 }}
            >
              {testing ? "Sending…" : "Send test notification"}
            </button>
          )}
          {lastOpen && (
            <div>
              <span style={{ color: c.label }}>Location: </span>
              <span style={{ color: lastOpen.hasLocation ? "#059669" : "#d97706" }}>{lastOpen.hasLocation ? "shared on that open" : "not shared on that open"}</span>
            </div>
          )}
        </div>
      )}
      {link && numbers.length === 0 && (
        <div style={{ fontSize: 11, color: c.label, marginTop: 8 }}>No mobile number on file for this loan.</div>
      )}
    </div>
  );
};

export default CustomerAppLink;
