"use client";
// The small status pill beside the loan number on the dashboard follow-up lists (Vehicle loans), with its
// dropdown: Active or For Seizing only. What happens after picking one is decided by the parent card.
import React, { useState } from "react";
import { createPortal } from "react-dom";
import { useUI } from "../context/UIContext";

const CHOICES = ["Active", "For Seizing"];

// Colours as on the loan pages' status pill; "For Seizing" is the amber of the circled F.
const LOOK = {
  Active: ["bg-emerald-500/10 border-emerald-500/30 text-emerald-600", "bg-emerald-500"],
  "For Seizing": ["bg-amber-500/10 border-amber-500 text-amber-500", "bg-amber-500"],
  Waiting: ["bg-blue-500/10 border-blue-500/40 text-blue-500 animate-pulse", "bg-blue-500"],
};

const FollowupStatusPill = ({ status, waiting, onPick }) => {
  const { isDarkMode } = useUI();
  const [menu, setMenu] = useState(null); // { x, y } while the list of statuses is open
  const shown = waiting ? "Waiting" : status || "Active";
  const [pill, dot] = LOOK[shown] || LOOK.Active;

  const open = (e) => {
    e.stopPropagation();
    if (waiting) return onPick(null); // the card explains that it is waiting
    const r = e.currentTarget.getBoundingClientRect();
    const height = CHOICES.length * 36 + 8;
    setMenu({
      x: Math.max(8, Math.min(r.left, window.innerWidth - 168)),
      y: r.bottom + height + 8 > window.innerHeight ? Math.max(8, r.top - height - 4) : r.bottom + 4,
    });
  };

  return (
    <>
      <button
        type="button"
        onClick={open}
        aria-label={`Loan status: ${shown}`}
        className={`inline-flex shrink-0 items-center gap-[3px] rounded-full border px-1 text-[8px] leading-[13px] font-black uppercase whitespace-nowrap ${pill}`}
      >
        <span className={`w-[5px] h-[5px] rounded-full ${dot}`} />
        {shown === "For Seizing" ? "Seizing" : shown}
      </button>
      {menu &&
        createPortal(
          <>
            <div className="fixed inset-0 z-[90]" onClick={() => setMenu(null)} />
            <div
              className="fixed z-[91] w-40 rounded-xl border shadow-xl py-1"
              style={{ left: menu.x, top: menu.y, background: isDarkMode ? "#1e293b" : "#ffffff", borderColor: isDarkMode ? "rgba(255,255,255,0.12)" : "#e2e8f0" }}
            >
              {CHOICES.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    setMenu(null);
                    if (s !== status) onPick(s);
                  }}
                  className="w-full text-left px-3 py-2.5 text-[11px] font-black uppercase tracking-wider"
                  style={{
                    color: isDarkMode ? "#f1f5f9" : "#0f172a",
                    background: s === status ? (isDarkMode ? "rgba(59,130,246,0.35)" : "#dbeafe") : "transparent",
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          </>,
          document.body,
        )}
    </>
  );
};

export default FollowupStatusPill;
