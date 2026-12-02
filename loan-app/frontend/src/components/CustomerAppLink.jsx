"use client";
import React, { useEffect, useState } from "react";
import { useToast } from "../context/ToastContext";
import { useUI } from "../context/UIContext";
import { getCustomerAppLink } from "../services/location.service";

// Bottom of every loan page (all 4 loan types): the loan's permanent
// customer-app link, with a Copy button. The customer page behind the link
// and the "send on WhatsApp" button come in later steps. The link is made
// once when the loan is created and never changes.
const CustomerAppLink = ({ loanModel, loanId }) => {
  const { showToast } = useToast();
  const { isDarkMode } = useUI();
  const [link, setLink] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!loanId) return undefined;
    getCustomerAppLink(loanModel, loanId)
      .then((d) => { if (!cancelled) setLink(d?.link || ""); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [loanModel, loanId]);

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

  const c = isDarkMode
    ? { card: "#1e293b", border: "rgba(255,255,255,0.12)", label: "#94a3b8", text: "#e2e8f0", btnBg: "rgba(59,130,246,0.2)", btnText: "#93c5fd" }
    : { card: "#ffffff", border: "#e2e8f0", label: "#64748b", text: "#0f172a", btnBg: "#eff6ff", btnText: "#2563eb" };

  return (
    <div style={{ marginTop: 24, background: c.card, border: `1px solid ${c.border}`, borderRadius: 16, padding: "12px 14px" }}>
      <div style={{ fontSize: 10, fontWeight: 900, letterSpacing: "0.12em", textTransform: "uppercase", color: c.label, marginBottom: 8 }}>
        Customer app link
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <div
          id="customer-app-link-text"
          style={{ flex: 1, minWidth: 0, fontSize: 12, fontWeight: 700, color: c.text, overflowWrap: "anywhere", wordBreak: "break-all", userSelect: "all" }}
        >
          {link || (failed ? "Link not available for this loan" : "Loading…")}
        </div>
        <button
          type="button"
          onClick={copy}
          disabled={!link}
          style={{ flexShrink: 0, fontSize: 11, fontWeight: 800, padding: "8px 14px", borderRadius: 10, border: "none", background: c.btnBg, color: c.btnText, cursor: link ? "pointer" : "not-allowed", opacity: link ? 1 : 0.5 }}
        >
          Copy
        </button>
      </div>
    </div>
  );
};

export default CustomerAppLink;
