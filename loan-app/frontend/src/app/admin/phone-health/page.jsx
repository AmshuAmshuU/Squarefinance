"use client";
import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import AuthGuard from "../../../components/AuthGuard";
import Navbar from "../../../components/Navbar";
import Sidebar from "../../../components/Sidebar";
import { useUI } from "../../../context/UIContext";
import { loanPathFor, whenIST } from "../../../context/LocationAlertContext";
import { usePhoneAlerts } from "../../../context/PhoneAlertContext";
import { getPhoneHealth } from "../../../services/phoneMonitor.service";

// Device Health: every customer phone that has the Square Finance customer app, WATCHED phones first, then by
// how serious their status is. Plus the unseen red phone alerts of the signed-in person.
const STATUS = {
  uninstalled: { label: "App uninstalled", color: "#b91c1c" },
  silent: { label: "Silent", color: "#b91c1c" },
  location_off: { label: "Location off", color: "#d97706" },
  permission: { label: "Location permission removed", color: "#d97706" },
  no_report: { label: "No report yet", color: "#64748b" },
  ok: { label: "OK", color: "#059669" },
};
const ago = (d) => {
  if (!d) return "never";
  const m = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (m < 60) return `${Math.max(m, 0)} min ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} days ago`;
};

const PhoneHealthPage = () => {
  const { isDarkMode } = useUI();
  const { items: alerts, count, markSeen, markAllSeen } = usePhoneAlerts();
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [filter, setFilter] = useState("all");

  const load = useCallback(async () => {
    try {
      setData(await getPhoneHealth());
      setErr("");
    } catch (e) {
      setErr(e.message || "Could not load");
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const c = isDarkMode
    ? { bg: "#0f172a", card: "#1e293b", border: "rgba(255,255,255,0.1)", text: "#f1f5f9", muted: "#94a3b8" }
    : { bg: "#f8fafc", card: "#ffffff", border: "#e2e8f0", text: "#0f172a", muted: "#64748b" };
  // Closed loans are not shown on this page - neither as phones nor in the alerts box below
  const closed = new Set(data?.closedLoanIds || []);
  const shownAlerts = alerts.filter((a) => !closed.has(String(a.loanId)));
  const hiddenAlertIds = data?.closedAlertIds || [];
  const shownCount = Math.max(0, count - hiddenAlertIds.length);
  const clearHidden = async () => {
    await Promise.all(hiddenAlertIds.map((id) => markSeen(id)));
    load();
  };
  const rows = (data?.rows || []).filter((r) => filter === "all" || (filter === "watched" ? r.watched : r.status !== "ok"));

  return (
    <AuthGuard>
      <div className="min-h-screen flex" style={{ background: c.bg }}>
        <Sidebar />
        <div className="flex-1 flex flex-col min-w-0">
          <Navbar />
          <main className="py-6 px-4 sm:px-8" style={{ maxWidth: 820, width: "100%" }}>
            <h1 style={{ fontSize: 22, fontWeight: 900, color: c.text, margin: 0 }}>📱 Cust Phone health</h1>
            <p style={{ fontSize: 12, color: c.muted, margin: "4px 0 14px" }}>
              Customer phones with the Square Finance app. Phones report every {data?.reportEveryMinutes ? Math.round(data.reportEveryMinutes / 60) : 6} hours (every {data?.closeWatchMinutes || 30} minutes for "For Seizing" and watched loans); "Silent" = no report for {data ? Math.round(data.silentAfterHours / 24) : 3} days.
              Red alerts come only for watched phones and for an uninstalled app.
            </p>

            {data && shownCount > 0 && (
              <div style={{ background: c.card, border: "1px solid #fca5a5", borderRadius: 14, padding: 12, marginBottom: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <span style={{ fontSize: 13, fontWeight: 900, color: "#b91c1c" }}>Your unseen phone alerts ({shownCount})</span>
                  <button type="button" onClick={markAllSeen} style={{ fontSize: 11, fontWeight: 800, border: "none", background: "transparent", color: c.muted, cursor: "pointer" }}>Mark all seen</button>
                </div>
                {shownAlerts.map((a) => (
                  <div key={a._id} style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", padding: "6px 0", borderTop: `1px solid ${c.border}` }}>
                    <div style={{ fontSize: 12, color: c.text }}>
                      <b>{a.label}</b> · Loan {a.loanNumber} · {a.customerName}
                      <div style={{ color: c.muted, fontSize: 11 }}>{whenIST(a.at)}{a.detail ? ` · ${a.detail}` : ""}</div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <Link prefetch={false} href={loanPathFor(a.loanModel, a.loanId)} style={{ fontSize: 11, fontWeight: 800, color: "#2563eb" }}>Open</Link>
                      <button type="button" onClick={() => markSeen(a._id)} style={{ fontSize: 11, fontWeight: 800, border: "none", background: "transparent", color: c.muted, cursor: "pointer" }}>Seen</button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* So the red number in the menu can still be cleared when it comes from a closed loan */}
            {hiddenAlertIds.length > 0 && (
              <p style={{ fontSize: 11, color: c.muted, margin: "0 0 10px" }}>
                {hiddenAlertIds.length} unseen alert{hiddenAlertIds.length === 1 ? "" : "s"} about closed loans not shown.{" "}
                <button type="button" onClick={clearHidden}
                  style={{ fontSize: 11, fontWeight: 800, border: "none", background: "transparent", color: "#2563eb", cursor: "pointer", padding: 0 }}>
                  Mark seen
                </button>
              </p>
            )}

            <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
              {[["all", "All phones"], ["watched", "Watched"], ["issues", "With issues"]].map(([k, l]) => (
                <button key={k} type="button" onClick={() => setFilter(k)}
                  style={{ fontSize: 11, fontWeight: 800, padding: "7px 12px", borderRadius: 999, border: `1px solid ${c.border}`, background: filter === k ? "#2563eb" : c.card, color: filter === k ? "#fff" : c.text, cursor: "pointer" }}>
                  {l}
                </button>
              ))}
              <button type="button" onClick={load} style={{ marginLeft: "auto", fontSize: 11, fontWeight: 800, border: "none", background: "transparent", color: "#2563eb", cursor: "pointer" }}>Refresh</button>
            </div>

            {err && <p style={{ color: "#b91c1c", fontSize: 13 }}>{err}</p>}
            {!data && !err && <p style={{ color: c.muted, fontSize: 13 }}>Loading…</p>}
            {data && rows.length === 0 && <p style={{ color: c.muted, fontSize: 13 }}>No phones here.</p>}

            {rows.map((r) => {
              const st = STATUS[r.status] || STATUS.ok;
              return (
                <Link prefetch={false} key={`${r.loanModel}-${r.loanId}`} href={loanPathFor(r.loanModel, r.loanId)}
                  style={{ display: "block", textDecoration: "none", background: c.card, border: `1px solid ${r.watched ? "#fca5a5" : c.border}`, borderLeft: `5px solid ${st.color}`, borderRadius: 12, padding: "10px 12px", marginBottom: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <div style={{ fontSize: 14, fontWeight: 900, color: c.text }}>
                      {r.loanNumber} · {r.customerName}
                      {r.vehicleNumber && <span style={{ fontStyle: "italic" }}> ({r.vehicleNumber})</span>}
                      {r.watched && <span style={{ marginLeft: 6, fontSize: 9, fontWeight: 900, color: "#fff", background: "#b91c1c", borderRadius: 6, padding: "2px 6px" }}>WATCHED</span>}
                    </div>
                    <div style={{ fontSize: 11, fontWeight: 900, color: st.color, whiteSpace: "nowrap" }}>{st.label}</div>
                  </div>
                  <div style={{ fontSize: 11, color: c.muted, marginTop: 3 }}>
                    Last report {ago(r.lastReportAt)}{r.lastReportAt ? ` (${whenIST(r.lastReportAt)})` : ""}{r.battery != null ? ` · battery ${r.battery}%` : ""}
                  </div>
                  {r.watched && r.watchReason && <div style={{ fontSize: 11, color: "#b91c1c", marginTop: 2 }}>Watching: {r.watchReason}</div>}
                </Link>
              );
            })}
          </main>
        </div>
      </div>
    </AuthGuard>
  );
};

export default PhoneHealthPage;
