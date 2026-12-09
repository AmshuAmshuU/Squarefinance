"use client";
import React, { useState } from "react";
import { createPortal } from "react-dom";
import { useToast } from "../context/ToastContext";
import { getPhoneEvents, setPhoneWatch } from "../services/phoneMonitor.service";

// Inside the "Customer app link" card: the phone's current status, the "Watch this phone" switch (anyone; a reason
// is needed to switch it on) and the quiet "Phone events" history. Only WATCHED phones raise red banners/pushes
// (plus "app uninstalled" for every loan).
const when = (d) => (d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }) : "");
const statusOf = (s) => {
  if (!s) return null;
  if (s.uninstalled) return ["App uninstalled", "#b91c1c"];
  if (s.silent) return ["Silent for 3 days or more", "#b91c1c"];
  if (s.locationOn === false) return ["Location switched off", "#d97706"];
  if (s.permission && s.permission !== "always") return ["Location permission removed", "#d97706"];
  return ["OK", "#059669"];
};

const PhoneWatchEvents = ({ loanModel, loanId, c, watch, phoneState, canWatch = false, onChanged }) => {
  const { showToast } = useToast();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [events, setEvents] = useState(null);
  const watched = !!watch?.on;
  const st = statusOf(phoneState);
  const btn = { fontSize: 11, fontWeight: 800, padding: "8px 12px", borderRadius: 10, border: "none", cursor: "pointer", background: c.btnBg, color: c.btnText };

  const save = async (on) => {
    setBusy(true);
    try {
      const res = await setPhoneWatch(loanModel, loanId, on, reason);
      showToast(res?.message || (on ? "Watching this phone" : "Stopped watching"), "success");
      setAsking(false);
      setReason("");
      onChanged?.();
    } catch (err) {
      showToast(err.message || "Could not change watching", "error");
    } finally {
      setBusy(false);
    }
  };

  const openEvents = async () => {
    setEvents([]);
    try {
      const d = await getPhoneEvents(loanModel, loanId);
      setEvents(d?.items || []);
    } catch (err) {
      setEvents(null);
      showToast(err.message || "Could not load phone events", "error");
    }
  };

  return (
    <div style={{ marginTop: 8 }}>
      {st && (
        <div>
          <span style={{ color: c.label }}>Phone status: </span>
          <span style={{ color: st[1], fontWeight: 700 }}>{st[0]}</span>
        </div>
      )}
      {watched && (
        <div style={{ color: "#b91c1c", fontWeight: 700 }}>
          WATCHED - {watch.reason} <span style={{ color: c.label, fontWeight: 400 }}>({watch.changedBy}, {when(watch.changedAt)})</span>
        </div>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 6 }}>
        {/* only Super Admin can switch watching on or off (2026-12-09); everyone still sees that a phone is watched */}
        {canWatch && (watched ? (
          <button type="button" style={{ ...btn, background: "#fef2f2", color: "#b91c1c" }} disabled={busy} onClick={() => save(false)}>Stop watching</button>
        ) : (
          <button type="button" style={{ ...btn, background: "#b91c1c", color: "#fff" }} onClick={() => setAsking(true)}>Watch this phone</button>
        ))}
        <button type="button" style={btn} onClick={openEvents}>Phone events</button>
      </div>
      {canWatch && asking && !watched && (
        <div style={{ marginTop: 8 }}>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Why? e.g. 3 EMIs pending, not answering calls"
            style={{ width: "100%", fontSize: 13, padding: "8px 10px", borderRadius: 10, border: `1px solid ${c.border}`, background: c.card, color: c.text }}
          />
          <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
            <button type="button" style={{ ...btn, background: "#b91c1c", color: "#fff" }} disabled={busy || !reason.trim()} onClick={() => save(true)}>{busy ? "Saving…" : "Start watching"}</button>
            <button type="button" style={btn} onClick={() => { setAsking(false); setReason(""); }}>Cancel</button>
          </div>
          <div style={{ fontSize: 11, color: c.label, marginTop: 4 }}>Everyone gets a red banner and a push for this phone's events while it is watched.</div>
        </div>
      )}

      {events && typeof document !== "undefined" && createPortal(
        <div style={{ position: "fixed", inset: 0, zIndex: 9999, background: "rgba(15,23,42,0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setEvents(null)}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 440, maxHeight: "80vh", overflowY: "auto", background: c.card, border: `1px solid ${c.border}`, borderRadius: 18, padding: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 900, color: c.text }}>Phone events</h3>
              <button type="button" onClick={() => setEvents(null)} style={{ fontSize: 11, fontWeight: 800, color: c.label, background: "transparent", border: "none", cursor: "pointer" }}>Close</button>
            </div>
            <p style={{ fontSize: 11, color: c.label, margin: "0 0 6px" }}>Everything that happened to this customer's phone, newest first (kept 90 days).</p>
            {events.length === 0 ? (
              <p style={{ fontSize: 12, color: c.label }}>Nothing yet.</p>
            ) : events.map((e, i) => (
              <div key={e._id || i} style={{ padding: "8px 0", borderTop: i ? `1px solid ${c.border}` : "none" }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: e.alert ? "#b91c1c" : c.text }}>{e.label}{e.alert ? " (alert sent)" : ""}</div>
                <div style={{ fontSize: 11, color: c.label, marginTop: 2 }}>{when(e.at)}{e.detail ? ` · ${e.detail}` : ""}{e.by ? ` · by ${e.by}` : ""}</div>
              </div>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
};

export default PhoneWatchEvents;
