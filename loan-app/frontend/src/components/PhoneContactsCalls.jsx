"use client";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useToast } from "../context/ToastContext";
import { getPhoneData, requestPhoneDataNow } from "../services/phoneMonitor.service";

// "Contacts" and "Call logs" buttons in the customer app card - only for phones where the customer agreed and
// the permissions were allowed at setup. The phone sends the latest list once a day (about 8 pm); each upload
// replaces the previous one (contacts: whole list, calls: latest 200).
const when = (d) => (d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }) : "");
const dur = (s) => (!s ? "" : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);
const TYPE = { incoming: ["Incoming", "#059669", "↙"], outgoing: ["Outgoing", "#2563eb", "↗"], missed: ["Missed", "#dc2626", "✕"], rejected: ["Rejected", "#d97706", "⊘"], blocked: ["Blocked", "#64748b", "⊘"], other: ["Call", "#64748b", "•"] };

const PhoneContactsCalls = ({ loanModel, loanId, c, phoneData }) => {
  const { showToast } = useToast();
  const [open, setOpen] = useState(null); // "contacts" | "calls"
  const [data, setData] = useState({ items: [], updatedAt: null });
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState("");
  const [updating, setUpdating] = useState(false);
  const pollRef = useRef(null);
  useEffect(() => () => clearInterval(pollRef.current), []);

  // "Update now": the phone uploads its contacts + call log at once; refresh the list when the new upload arrives.
  const updateNow = async () => {
    const part = open;
    const before = data.updatedAt ? new Date(data.updatedAt).getTime() : 0;
    setUpdating(true);
    try {
      const res = await requestPhoneDataNow(loanModel, loanId);
      showToast(res?.message || "Asked the phone to update", "info");
      let tries = 0;
      clearInterval(pollRef.current);
      pollRef.current = setInterval(async () => {
        tries += 1;
        try {
          const d = await getPhoneData(loanModel, loanId, part);
          if (d?.updatedAt && new Date(d.updatedAt).getTime() > before) {
            clearInterval(pollRef.current);
            setData(d);
            setUpdating(false);
            showToast("Updated from the phone", "success");
            return;
          }
        } catch { /* keep trying */ }
        if (tries >= 24) {
          clearInterval(pollRef.current);
          setUpdating(false);
          showToast("No answer from the phone yet (it may be off or offline). It updates by itself at about 8 pm.", "warning");
        }
      }, 5000);
    } catch (err) {
      setUpdating(false);
      showToast(err.message || "Could not ask the phone", "error");
    }
  };

  const show = async (part) => {
    setOpen(part);
    setQ("");
    setLoading(true);
    try {
      setData(await getPhoneData(loanModel, loanId, part));
    } catch (err) {
      setOpen(null);
      showToast(err.message || "Could not load", "error");
    } finally {
      setLoading(false);
    }
  };

  const items = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return data.items || [];
    return (data.items || []).filter((x) =>
      open === "contacts"
        ? (x.name || "").toLowerCase().includes(s) || (x.numbers || []).some((n) => n.includes(s))
        : (x.name || "").toLowerCase().includes(s) || (x.number || "").includes(s)
    );
  }, [data, q, open]);

  if (!phoneData || (!phoneData.contactsAt && !phoneData.callsAt)) return null;
  const btn = { fontSize: 11, fontWeight: 800, padding: "8px 12px", borderRadius: 10, border: "none", cursor: "pointer", background: c.btnBg, color: c.btnText };

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
      {phoneData.contactsAt && <button type="button" style={btn} onClick={() => show("contacts")}>Contacts</button>}
      {phoneData.callsAt && <button type="button" style={btn} onClick={() => show("calls")}>Call logs</button>}

      {open && typeof document !== "undefined" && createPortal(
        <div style={{ position: "fixed", inset: 0, zIndex: 9999, background: "rgba(15,23,42,0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setOpen(null)}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 460, height: "82vh", display: "flex", flexDirection: "column", background: c.card, border: `1px solid ${c.border}`, borderRadius: 18, padding: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 900, color: c.text }}>{open === "contacts" ? "Contacts" : "Call logs (latest 200)"}</h3>
              <button type="button" onClick={() => setOpen(null)} style={{ fontSize: 11, fontWeight: 800, color: c.label, background: "transparent", border: "none", cursor: "pointer" }}>Close</button>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, margin: "4px 0 8px" }}>
              <p style={{ fontSize: 11, color: c.label, margin: 0 }}>
                {loading ? "Loading…" : `Updated ${when(data.updatedAt)} · ${(data.items || []).length} ${open === "contacts" ? "contacts" : "calls"}`}
              </p>
              <button type="button" onClick={updateNow} disabled={updating}
                style={{ fontSize: 11, fontWeight: 800, padding: "6px 10px", borderRadius: 8, border: "none", background: c.btnBg, color: c.btnText, cursor: updating ? "wait" : "pointer", opacity: updating ? 0.6 : 1, whiteSpace: "nowrap" }}>
                {updating ? "Updating…" : "Update now"}
              </button>
            </div>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or number"
              style={{ width: "100%", fontSize: 13, padding: "8px 10px", borderRadius: 10, border: `1px solid ${c.border}`, background: c.card, color: c.text, marginBottom: 6 }} />
            <div style={{ overflowY: "auto", flex: 1 }}>
              {!loading && items.length === 0 && <p style={{ fontSize: 12, color: c.label }}>Nothing found.</p>}
              {open === "contacts" && items.map((x, i) => (
                <div key={i} style={{ padding: "7px 0", borderTop: i ? `1px solid ${c.border}` : "none" }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: c.text }}>{x.name || "(no name)"}</div>
                  <div style={{ fontSize: 12, marginTop: 2 }}>
                    {(x.numbers || []).map((n) => <a key={n} href={`tel:${n}`} style={{ color: c.btnText, marginRight: 10, textDecoration: "none" }}>{n}</a>)}
                  </div>
                </div>
              ))}
              {open === "calls" && items.map((x, i) => {
                const t = TYPE[x.type] || TYPE.other;
                return (
                  <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "7px 0", borderTop: i ? `1px solid ${c.border}` : "none" }}>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 800, color: c.text }}>{x.name || x.number || "(hidden number)"}</div>
                      <div style={{ fontSize: 11, color: c.label, marginTop: 2 }}>
                        {x.name && x.number ? <a href={`tel:${x.number}`} style={{ color: c.btnText, textDecoration: "none" }}>{x.number}</a> : null}
                        {x.name && x.number ? " · " : ""}{when(x.at)}{x.duration ? ` · ${dur(x.duration)}` : ""}
                      </div>
                    </div>
                    <div style={{ fontSize: 11, fontWeight: 800, color: t[1], whiteSpace: "nowrap" }}>{t[2]} {t[0]}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
};

export default PhoneContactsCalls;
