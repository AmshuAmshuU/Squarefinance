"use client";
// The search icon beside "System Dashboard": find every loan a mobile number (full or part) is on, as the
// customer's or a guarantor's. Tapping a result opens that loan in edit mode; Back returns here with the search.
import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Search, X, Loader2 } from "lucide-react";
import { useUI } from "../context/UIContext";
import { searchLoansByMobile } from "../services/loan.service";
import { readSnapshot } from "../utils/backNavigation";

const EDIT_PATH = {
  Vehicle: "/admin/loans/edit",
  Weekly: "/admin/weekly-loans/edit",
  Daily: "/admin/daily-loans/edit",
  Interest: "/admin/interest-loan/edit",
};
const MEMORY_KEY = "sf_dash_mobile_search";
const readMemory = () => {
  try {
    if (!readSnapshot("/admin/dashboard")) return null; // only when the dashboard was just opened by Back
    return JSON.parse(sessionStorage.getItem(MEMORY_KEY));
  } catch {
    return null;
  }
};
const writeMemory = (value) => {
  try {
    sessionStorage.setItem(MEMORY_KEY, JSON.stringify(value));
  } catch {}
};

const STATUS_COLOR = { Active: "#059669", "For Seizing": "#f59e0b", Seized: "#e11d48", Pending: "#d97706", Closed: "#64748b" };

// The typed digits highlighted inside the number
const Highlighted = ({ number, q }) => {
  const i = String(number).indexOf(q);
  if (i < 0) return number;
  return (
    <>
      {number.slice(0, i)}
      <mark style={{ background: "#fde68a", color: "#0f172a", borderRadius: 3 }}>{number.slice(i, i + q.length)}</mark>
      {number.slice(i + q.length)}
    </>
  );
};

const MobileSearch = () => {
  const router = useRouter();
  const { isDarkMode: dark } = useUI();
  const [memory] = useState(readMemory);
  const [open, setOpen] = useState(!!memory?.open);
  const [value, setValue] = useState(memory?.q || "");
  const [result, setResult] = useState(null); // { q, total, items }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = async (text) => {
    const q = String(text).replace(/\D/g, "");
    if (q.length < 4) {
      setResult(null);
      setError("Type at least 4 digits of the mobile number");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await searchLoansByMobile(q);
      setResult(res.data);
      writeMemory({ open: true, q });
    } catch (e) {
      setResult(null);
      setError(e.message || "Search failed");
    } finally {
      setBusy(false);
    }
  };

  // Coming back from a loan: show the same search again
  useEffect(() => {
    if (memory?.open && memory.q) run(memory.q);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    setResult(null);
    setValue("");
    setError("");
    writeMemory({ open: false, q: "" });
  };

  const c = dark
    ? { bg: "#1e293b", text: "#f1f5f9", sub: "#cbd5e1", muted: "#94a3b8", line: "rgba(255,255,255,0.08)", soft: "rgba(255,255,255,0.05)", link: "#7db4ff" }
    : { bg: "#ffffff", text: "#0f172a", sub: "#334155", muted: "#64748b", line: "#f1f5f9", soft: "#f8fafc", link: "#2563eb" };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Search loans by mobile number"
        className="shrink-0 w-10 h-10 rounded-xl bg-blue-500/10 border border-blue-500/30 text-blue-600 flex items-center justify-center"
      >
        <Search className="w-5 h-5" />
      </button>
      {open &&
        createPortal(
          <div className="fixed inset-0 z-[80] flex items-start justify-center p-3 pt-10" style={{ background: "rgba(15,23,42,0.6)" }} onClick={close}>
            <div
              className="w-full max-w-md max-h-[82vh] flex flex-col rounded-3xl overflow-hidden shadow-2xl"
              style={{ background: c.bg }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-4 pt-3 pb-2">
                <h3 className="text-sm font-black" style={{ color: c.text }}>Search by mobile number</h3>
                <button type="button" onClick={close} aria-label="Close" className="w-8 h-8 rounded-full flex items-center justify-center" style={{ background: c.soft, color: c.muted }}>
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form
                className="flex gap-2 px-4 pb-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  e.currentTarget.querySelector("input")?.blur(); // put the phone keyboard away
                  run(value);
                }}
              >
                {/* 16px text: anything smaller makes iPhones zoom in on tapping the box */}
                <input
                  type="tel"
                  inputMode="numeric"
                  autoFocus={!memory?.open}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  placeholder="Full or part of the number"
                  className="flex-1 min-w-0 rounded-xl border-2 px-3 py-2 text-[16px] font-bold outline-none"
                  style={{ background: c.bg, color: c.text, borderColor: "#2563eb" }}
                />
                <button type="submit" disabled={busy} className="rounded-xl bg-blue-600 text-white px-4 text-[11px] font-black uppercase tracking-widest disabled:opacity-60">
                  Search
                </button>
              </form>

              {error && <p className="px-4 pb-3 text-xs font-bold text-red-500">{error}</p>}
              {busy && (
                <div className="p-6 flex justify-center">
                  <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
                </div>
              )}
              {!busy && result && (
                <>
                  <p className="px-4 py-2 text-[10px] font-black uppercase tracking-widest" style={{ background: c.soft, color: c.muted }}>
                    {result.total === 0 ? "No loans found for this number" : `${result.total} loan${result.total === 1 ? "" : "s"} found`}
                    {result.total > result.items.length ? ` · showing ${result.items.length}, type more digits` : ""}
                  </p>
                  <div className="overflow-y-auto">
                    {result.items.map((l) => (
                      <button
                        key={`${l.type}-${l._id}`}
                        type="button"
                        onClick={() => {
                          writeMemory({ open: true, q: result.q });
                          router.push(`${EDIT_PATH[l.type]}/${l._id}`);
                        }}
                        className="w-full text-left grid grid-cols-[58px_minmax(0,1fr)_auto] gap-2 items-center px-4 py-2.5"
                        style={{ borderBottom: `1px solid ${c.line}`, opacity: l.status === "Closed" ? 0.6 : 1 }}
                      >
                        <span>
                          <span className="block text-sm font-black underline" style={{ color: c.link }}>{l.loanNumber}</span>
                          <span className="block text-[8px] font-black uppercase tracking-wide" style={{ color: c.muted }}>{l.type}</span>
                        </span>
                        <span className="min-w-0">
                          <span className="block text-[11px] font-black truncate" style={{ color: c.sub }}>
                            {l.customerName || "-"}
                            {l.vehicleNumber ? <span className="font-bold italic" style={{ color: c.muted }}> ({l.vehicleNumber})</span> : null}
                          </span>
                          {l.matches.map((m, i) => (
                            <span key={i} className="block text-[11px] font-bold mt-0.5" style={{ color: c.muted }}>
                              <Highlighted number={m.number} q={result.q} />
                              <span
                                className="ml-1.5 rounded px-1 text-[8px] font-black uppercase"
                                style={m.who === "customer" ? { background: "rgba(59,130,246,0.18)", color: c.link } : { background: "rgba(168,85,247,0.18)", color: "#a855f7" }}
                              >
                                {m.who === "customer" ? "Customer" : `Guarantor${l.guarantorName ? `: ${l.guarantorName}` : ""}`}
                              </span>
                            </span>
                          ))}
                        </span>
                        <span
                          className="rounded-full border px-1.5 text-[8px] font-black uppercase whitespace-nowrap"
                          style={{ color: STATUS_COLOR[l.status] || c.muted, borderColor: STATUS_COLOR[l.status] || c.muted }}
                        >
                          {l.status === "For Seizing" ? "Seizing" : l.status}
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};

export default MobileSearch;
