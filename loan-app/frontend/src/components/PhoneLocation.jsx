"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useToast } from "../context/ToastContext";
import { getPhoneLocations, locatePhoneNow } from "../services/location.service";

// Inside the "Customer app link" card, for loans whose customer has the Android app: where the phone was at
// its last report (it reports by itself every 6 hours, every 30 minutes on "For Seizing" and watched loans), "Locate now" (any staff member) and the History list.
const when = (d) =>
  d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", hour12: true }) : "";
const ago = (d) => {
  if (!d) return "";
  const m = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ${m % 60} min ago` : `${Math.floor(h / 24)} day${h >= 48 ? "s" : ""} ago`;
};
const SOURCE = { interval: "Scheduled", locate: "Locate now", start: "App opened" };
const why = (r) =>
  r.permission === "none" ? "Location permission is off on the phone"
    : r.locationOn === false ? "Location is switched off on the phone"
      : r.permission === "while-using" ? "Location allowed only while the app is open"
        : "The phone could not find its location";
const mapUrl = (r) => `https://www.google.com/maps?q=${r.lat},${r.lng}`;

const PhoneLocation = ({ loanModel, loanId, c }) => {
  const { showToast } = useToast();
  const [items, setItems] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [locating, setLocating] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const pollRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const d = await getPhoneLocations(loanModel, loanId, { limit: 48 });
      setItems((d?.items || []).filter((r) => r.lat != null));
    } catch {
      /* card still works without it */
    } finally {
      setLoaded(true);
    }
  }, [loanModel, loanId]);

  useEffect(() => { load(); return () => clearInterval(pollRef.current); }, [load]);

  const locateNow = async () => {
    setLocating(true);
    try {
      const res = await locatePhoneNow(loanModel, loanId);
      const since = res?.data?.requestedAt;
      showToast("Asked the phone - waiting for its answer…", "info");
      let tries = 0;
      clearInterval(pollRef.current);
      pollRef.current = setInterval(async () => {
        tries += 1;
        try {
          const d = await getPhoneLocations(loanModel, loanId, { since, limit: 5 });
          const fresh = (d?.items || []).find((r) => r.source === "locate");
          if (fresh) {
            clearInterval(pollRef.current);
            setLocating(false);
            await load();
            showToast(fresh.lat != null ? "Phone location received" : `Phone answered: ${why(fresh)}`, fresh.lat != null ? "success" : "warning");
            return;
          }
        } catch { /* keep trying */ }
        if (tries >= 24) {
          clearInterval(pollRef.current);
          setLocating(false);
          showToast("No answer from the phone yet (it may be switched off or offline). It will report on its own later.", "warning");
        }
      }, 5000);
    } catch (err) {
      setLocating(false);
      showToast(err.message || "Could not ask the phone", "error");
    }
  };

  const last = items[0];
  const lastWithFix = items.find((r) => r.lat != null);
  const btn = { fontSize: 11, fontWeight: 800, padding: "8px 12px", borderRadius: 10, border: "none", cursor: "pointer", background: c.btnBg, color: c.btnText };

  return (
    <div style={{ marginTop: 8 }}>
      <div>
        <span style={{ color: c.label }}>Phone location: </span>
        {!loaded ? "…" : !last ? "no report yet" : lastWithFix
          ? <span>{when(lastWithFix.receivedAt)} <span style={{ color: c.label }}>({ago(lastWithFix.receivedAt)})</span></span>
          : <span style={{ color: "#d97706" }}>{why(last)}</span>}
      </div>
      {last && last.lat == null && lastWithFix && (
        <div style={{ color: "#d97706" }}>Latest report ({ago(last.receivedAt)}): {why(last)}</div>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 6 }}>
        {lastWithFix && (
          <button type="button" style={btn} onClick={() => window.open(mapUrl(lastWithFix), "_blank", "noopener,noreferrer")}>Open map</button>
        )}
        <button type="button" style={{ ...btn, opacity: locating ? 0.6 : 1, cursor: locating ? "wait" : "pointer" }} disabled={locating} onClick={locateNow}>
          {locating ? "Locating…" : "Locate now"}
        </button>
        {items.length > 0 && <button type="button" style={btn} onClick={() => setShowAll(true)}>History</button>}
      </div>

      {showAll && typeof document !== "undefined" && createPortal(
        <div style={{ position: "fixed", inset: 0, zIndex: 9999, background: "rgba(15,23,42,0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setShowAll(false)}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 440, maxHeight: "80vh", overflowY: "auto", background: c.card, border: `1px solid ${c.border}`, borderRadius: 18, padding: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 900, color: c.text }}>Phone location history</h3>
              <button type="button" onClick={() => setShowAll(false)} style={{ fontSize: 11, fontWeight: 800, color: c.label, background: "transparent", border: "none", cursor: "pointer" }}>Close</button>
            </div>
            <p style={{ fontSize: 11, color: c.label, margin: "0 0 6px" }}>Last {items.length} reports. Reports are kept for 30 days.</p>
            {items.map((r, i) => (
              <div key={r._id || i} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "8px 0", borderTop: i ? `1px solid ${c.border}` : "none" }}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: c.text }}>{when(r.receivedAt)}</div>
                  <div style={{ fontSize: 11, color: c.label, marginTop: 2 }}>
                    {SOURCE[r.source] || r.source}
                    {r.battery != null ? ` · battery ${r.battery}%` : ""}
                    {r.lat != null ? ` · within ${r.accuracy ?? "?"} m` : ` · ${why(r)}`}
                  </div>
                </div>
                {r.lat != null && (
                  <button type="button" onClick={() => window.open(mapUrl(r), "_blank", "noopener,noreferrer")} style={{ ...btn, whiteSpace: "nowrap" }}>Open map</button>
                )}
              </div>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
};

export default PhoneLocation;
