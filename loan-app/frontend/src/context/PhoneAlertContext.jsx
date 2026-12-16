"use client";
import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { getToken } from "../utils/auth";
import { getUnseenPhoneAlerts, markPhoneAlertSeen, markAllPhoneAlertsSeen } from "../services/phoneMonitor.service";
import { loanPathFor, whenIST } from "./LocationAlertContext";

// Red alerts about customer-app phones, for EVERY signed-in person - but only for:
//   - "App uninstalled" on any loan, and
//   - any phone event of a loan the office chose to WATCH ("Watch this phone").
// Everything else stays quiet in the loan's "Phone events" history. Each person's banner/count is their own
// until THEY tap Seen. Same look and behaviour as the customer-location banner.

const PhoneAlertContext = createContext({ count: 0, items: [], markSeen: async () => {}, markAllSeen: async () => {}, refresh: async () => {} });
export const usePhoneAlerts = () => useContext(PhoneAlertContext);

const Banner = ({ items, count, markSeen }) => {
  const pathname = usePathname();
  if (!items.length || pathname === "/admin/phone-health" || pathname === "/admin/login") return null;
  const u = items[0];
  const more = count - 1;
  const red = u.type === "uninstalled";
  return (
    // Bottom of the screen, so it never hides (or hides behind) the customer-location banner at the top.
    <div aria-live="assertive" style={{ position: "fixed", bottom: 16, left: 0, right: 0, zIndex: 9997, display: "flex", flexDirection: "column-reverse", alignItems: "center", gap: 8, padding: "0 12px", pointerEvents: "none" }}>
      <div role="alert" style={{ pointerEvents: "auto", width: "100%", maxWidth: 560, background: red ? "#7f1d1d" : "#b91c1c", color: "#fff", borderRadius: 14, padding: "10px 12px", boxShadow: "0 8px 24px rgba(127,29,29,0.5)", border: "1px solid rgba(255,255,255,0.25)" }}>
        <div style={{ fontSize: 13, fontWeight: 900 }}>{red ? "📵" : "⚠️"} {u.label}{red ? "" : " · watched phone"}</div>
        <div style={{ fontSize: 12, marginTop: 2, opacity: 0.95 }}>
          Loan {u.loanNumber || "-"} · {u.customerName || "-"} · {whenIST(u.at)}{u.detail ? ` · ${u.detail}` : ""}
        </div>
        <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
          <Link prefetch={false} href={loanPathFor(u.loanModel, u.loanId)} style={{ fontSize: 11, fontWeight: 800, padding: "6px 10px", borderRadius: 8, background: "#fff", color: "#7f1d1d", textDecoration: "none" }}>Open loan</Link>
          <button type="button" onClick={() => markSeen(u._id)} style={{ fontSize: 11, fontWeight: 800, padding: "6px 10px", borderRadius: 8, border: "none", background: "rgba(255,255,255,0.2)", color: "#fff", cursor: "pointer" }}>Seen</button>
        </div>
      </div>
      {more > 0 && (
        <Link href="/admin/phone-health" style={{ pointerEvents: "auto", fontSize: 11, fontWeight: 800, background: "#450a0a", color: "#fff", borderRadius: 999, padding: "5px 12px", textDecoration: "none" }}>
          +{more} more phone alert{more === 1 ? "" : "s"} - see all
        </Link>
      )}
    </div>
  );
};

export const PhoneAlertProvider = ({ children }) => {
  const [count, setCount] = useState(0);
  const [items, setItems] = useState([]);
  const timer = useRef(null);

  const refresh = useCallback(async () => {
    if (!getToken()) return;
    try {
      const res = await getUnseenPhoneAlerts();
      const d = res.data || { count: 0, items: [] };
      setCount(d.count);
      setItems(d.items);
    } catch {
      /* backend asleep or offline - next event / focus / minute */
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(refresh, 0);
    timer.current = setInterval(refresh, 60000);
    const onEvent = () => refresh();
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("phone-alert", onEvent);
    window.addEventListener("focus", onEvent);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(t);
      clearInterval(timer.current);
      window.removeEventListener("phone-alert", onEvent);
      window.removeEventListener("focus", onEvent);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const markSeen = useCallback(async (id) => {
    setItems((p) => p.filter((i) => String(i._id) !== String(id)));
    setCount((p) => Math.max(0, p - 1));
    try { await markPhoneAlertSeen(id); } catch { refresh(); }
  }, [refresh]);

  const markAllSeen = useCallback(async () => {
    setItems([]);
    setCount(0);
    try { await markAllPhoneAlertsSeen(); } catch { refresh(); }
  }, [refresh]);

  return (
    <PhoneAlertContext.Provider value={{ count, items, markSeen, markAllSeen, refresh }}>
      {children}
      <Banner items={items} count={count} markSeen={markSeen} />
    </PhoneAlertContext.Provider>
  );
};
