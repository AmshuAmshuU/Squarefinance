"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { getCustomerPage, recordAppOpen } from "../../../services/customerApp.service";

// The customer's own page, opened from the permanent link (no login, no staff
// screens). Shows ONLY: customer name, loan number, vehicle number (vehicle loans), photo and
// the EMI table with no amounts anywhere. Nothing on it can be edited.
// Always light colours, English for now (Kannada text comes later).
const OFFICE_PHONE = "9900900007";
// The number customers type into their UPI payment apps (shown under the QR code in the Payment card)
const PAYMENT_NUMBER = "9900900007";
const PAYMENT_NUMBER_SHOWN = "99009 00007";
// Tapping the UPI ID opens Android's own list of the UPI apps installed on the phone (Google Pay, PhonePe, Paytm...)
// with the payee already filled in. No amount on purpose - the customer enters it in his own app.
const UPI_ID = "purus.chandu-4@okaxis";
const UPI_LINK = `upi://pay?pa=${UPI_ID}&pn=Square%20Finance&cu=INR`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "2026-09-28" -> "28 Sep 2026" (always with the year)
const fmtDate = (ymd) => {
  if (!ymd) return "";
  const [y, m, d] = ymd.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};
// The name column is narrow now (the Payment card takes the right side): shrink a name a little when it has a very long word
// so it is never broken in the middle of a word.
const nameSize = (name) => {
  const longest = String(name || "").split(/\s+/).reduce((m, w) => Math.max(m, w.length), 0);
  return longest <= 9 ? 15 : longest <= 11 ? 13.5 : 11.5;
};
const days = (n) => `${n} day${n === 1 ? "" : "s"}`;

const statusOf = (r) => {
  switch (r.state) {
    case "paid": return { text: r.paidDate ? fmtDate(r.paidDate) : "Paid", cls: "text-emerald-600 font-semibold" };
    case "waiting": return { text: "Waiting for approval", cls: "text-amber-600" };
    case "overdue": return { text: "Pending", cls: "text-red-600 font-bold" };
    case "part_overdue": return { text: "Part paid", cls: "text-red-600 font-bold" };
    case "part": return { text: "Part paid", cls: "text-amber-600" };
    case "due_today": return { text: "Due today", cls: "text-amber-600 font-bold" };
    default: return { text: "Upcoming", cls: "text-slate-500" };
  }
};

const Header = () => {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative flex items-center justify-between gap-2 pb-3 mb-4 border-b border-slate-200">
      <div className="flex items-center gap-1.5 min-w-0">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.jpg" alt="Square Finance" width={44} height={44} style={{ width: 44, height: 44, objectFit: "contain" }} />
        <div className="text-[13px] font-bold tracking-wide leading-tight text-slate-900">SQUARE<br />FINANCE</div>
      </div>

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Notifications"
        className="shrink-0 w-10 h-10 rounded-full border border-slate-300 bg-white text-slate-700 flex items-center justify-center"
      >
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
      </button>

      <div className="flex flex-col items-end gap-1 shrink-0">
        <span className="text-[11px] text-slate-500 font-semibold">Office contact</span>
        <a
          href={`tel:${OFFICE_PHONE}`}
          className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 text-emerald-700 px-3 py-1.5 text-[13px] font-bold"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2Z" />
          </svg>
          {OFFICE_PHONE}
        </a>
      </div>

      {open && (
        <div className="absolute left-0 right-0 top-full mt-2 z-20 rounded-xl border border-slate-200 bg-white shadow-lg p-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[15px] font-bold">Notifications</span>
            <button type="button" onClick={() => setOpen(false)} className="text-[13px] font-semibold text-slate-500">Close</button>
          </div>
          <p className="text-[14px] text-slate-500 py-3">No notifications yet.</p>
        </div>
      )}
    </div>
  );
};

// Same five papers as the staff app's "Vehicle documents" card (vehicle loans only)
// The five vehicle papers (vehicle loans only), same list as the staff app's "Vehicle documents" card.
// Uploaded + approved ones open full screen to look at; the rest are greyed out as "Not available".
const DocumentsMenu = ({ documents }) => {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [viewing, setViewing] = useState(null);
  const [zoom, setZoom] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const pick = (d) => {
    setOpen(false);
    if (d.url) { setViewing(d); setZoom(false); setLoaded(false); setNote(""); }
    else setNote(`${d.label} is not available yet.`);
  };

  return (
    <div className="relative shrink-0 self-start">
      <button
        type="button"
        onClick={() => { setOpen((v) => !v); setNote(""); }}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-[13px] font-bold text-slate-800"
      >
        Documents
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open && (
        <div className="absolute left-0 top-full mt-1 z-20 w-52 rounded-xl border border-slate-200 bg-white shadow-lg overflow-hidden">
          {documents.map((d) => (
            <button
              key={d.key}
              type="button"
              onClick={() => pick(d)}
              className="flex w-full items-center justify-between gap-2 text-left px-4 py-3 text-[14px] font-semibold border-b border-slate-100 last:border-b-0"
            >
              <span className={d.url ? "text-slate-800" : "text-slate-400"}>{d.label}</span>
              <span className={`text-[11px] font-semibold ${d.url ? "text-emerald-600" : "text-slate-400"}`}>{d.url ? "View" : "Not available"}</span>
            </button>
          ))}
        </div>
      )}
      {note && <p className="absolute left-0 top-full mt-1 w-48 text-[12px] text-slate-500 text-left">{note}</p>}

      {viewing && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black" onClick={() => setViewing(null)}>
          <div className="flex items-center justify-between px-4 py-3 text-white" onClick={(e) => e.stopPropagation()}>
            <span className="text-[16px] font-bold">{viewing.label}</span>
            <div className="flex gap-2">
              <button type="button" onClick={() => setZoom((z) => !z)} className="rounded-lg bg-white/15 px-3 py-2 text-[13px] font-bold">{zoom ? "Fit" : "Zoom"}</button>
              <button type="button" onClick={() => setViewing(null)} className="rounded-lg bg-white px-3 py-2 text-[13px] font-bold text-slate-900">Close</button>
            </div>
          </div>
          <div className="flex-1 overflow-auto px-2 pb-4" onClick={(e) => e.stopPropagation()}>
            {!loaded && <p className="text-center text-white/80 text-[14px] py-10">Loading…</p>}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={viewing.url}
              alt={viewing.label}
              onLoad={() => setLoaded(true)}
              style={{ width: zoom ? "240%" : "100%", maxWidth: "none", display: loaded ? "block" : "none", margin: "0 auto", background: "#fff" }}
            />
          </div>
        </div>
      )}
    </div>
  );
};

const PhotoTile = ({ url, small }) => {
  // If the picture cannot be loaded for any reason, show the grey silhouette instead of an empty box
  const [broken, setBroken] = useState(false);
  return (
  <div className={`${small ? "w-[54px] h-[66px]" : "w-[62px] h-[80px]"} shrink-0 rounded-lg border border-slate-300 bg-slate-200 text-slate-400 overflow-hidden flex items-center justify-center`}>
    {url && !broken ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={url} alt="" className="w-full h-full object-cover" onError={() => setBroken(true)} />
    ) : (
      <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7" />
      </svg>
    )}
  </div>
  );
};

// "Payment": the company's payment QR code (tap = big) and the number to type in a UPI app (tap = call). Not shown on closed loans.
const PaymentCard = () => {
  const [big, setBig] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <div className="self-start rounded-xl border-2 border-green-600 bg-green-50 px-1.5 py-2 text-center">
      <p className="text-[12px] font-bold mb-1">Payment</p>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/payment-qr.jpg"
        alt="Payment QR code"
        onClick={() => setBig(true)}
        style={{ width: 104, height: 104, objectFit: "contain", display: "block", margin: "0 auto", background: "#fff", border: "1px solid #cbd5e1", borderRadius: 6, cursor: "zoom-in" }}
      />
      <a href={UPI_LINK} className="block text-[10px] font-bold mt-1 underline" style={{ color: "#1d4ed8", overflowWrap: "anywhere" }}>
        {UPI_ID}
      </a>
      <a href={`tel:${PAYMENT_NUMBER}`} className="block text-[16px] font-bold tracking-wide mt-1" style={{ color: "inherit", textDecoration: "none" }}>
        {PAYMENT_NUMBER_SHOWN}
      </a>
      {big && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 px-4" onClick={() => setBig(false)}>
          <div className="w-full max-w-[280px] rounded-2xl bg-white p-4 text-center" onClick={(e) => e.stopPropagation()}>
            <p className="text-[14px] font-bold mb-2">Payment</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/payment-qr.jpg" alt="Payment QR code" style={{ width: "100%", maxWidth: 230, margin: "0 auto", display: "block", background: "#fff", border: "1px solid #cbd5e1", borderRadius: 6 }} />
            <a href={UPI_LINK} className="block text-[15px] font-bold mt-2 underline" style={{ color: "#1d4ed8", overflowWrap: "anywhere" }}>{UPI_ID}</a>
            <button
              type="button"
              onClick={() => { try { navigator.clipboard.writeText(UPI_ID); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch (e) { /* no clipboard */ } }}
              className="mt-1 rounded-md border border-slate-300 px-3 py-1 text-[12px] font-bold text-slate-700"
            >
              {copied ? "Copied" : "Copy UPI ID"}
            </button>
            <a href={`tel:${PAYMENT_NUMBER}`} className="block text-[20px] font-bold tracking-wide mt-2" style={{ color: "inherit", textDecoration: "none" }}>{PAYMENT_NUMBER_SHOWN}</a>
            <button type="button" onClick={() => setBig(false)} className="mt-3 rounded-lg border border-slate-300 px-4 py-2 text-[13px] font-bold text-slate-700">Close</button>
          </div>
        </div>
      )}
    </div>
  );
};

export default function CustomerPage() {
  const { token } = useParams();
  const [state, setState] = useState("loading"); // loading | ready | invalid | error
  const [slow, setSlow] = useState(false);
  const [data, setData] = useState(null);

  const load = () => {
    setState("loading");
    getCustomerPage(token)
      .then((d) => { setData(d); setState("ready"); })
      .catch((e) => setState(e?.code === "INVALID" ? "invalid" : "error"));
  };

  // Lets the phone install this page as a home-screen app (its own small worker, scope /c/)
  useEffect(() => {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/c/sw.js", { scope: "/c/" }).catch(() => {});
    }
  }, []);

  // Tell the office the app was opened (and where the phone is, if it allows it).
  // Not for closed loans. Opens within 2 minutes count as one.
  const lastReport = useRef(0);
  const reportOpen = useCallback(() => {
    if (Date.now() - lastReport.current < 2 * 60 * 1000) return;
    lastReport.current = Date.now();
    if (typeof navigator === "undefined" || !navigator.geolocation) { recordAppOpen(token, null); return; }
    navigator.geolocation.getCurrentPosition(
      (p) => recordAppOpen(token, { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      () => recordAppOpen(token, null),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
    );
  }, [token]);

  useEffect(() => {
    if (state !== "ready" || !data || data.closed) return undefined;
    reportOpen();
    const onVisible = () => { if (document.visibilityState === "visible") reportOpen(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [state, data, reportOpen]);

  useEffect(() => {
    if (!token) return undefined;
    load();
    // The server can take up to a minute to wake up - say so, so nobody thinks it is broken.
    const t = setTimeout(() => setSlow(true), 6000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  return (
    <div className="min-h-screen bg-white text-slate-900" style={{ colorScheme: "light" }}>
      <div className="w-full max-w-md mx-auto px-4 py-4">
        {/* Top strip, edge to edge: Kannada film heroes with the auto and Karnataka flag in the middle. ONE picture,
            so it scales evenly on every phone (public/hero-strip.webp, 1170x180). */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/hero-strip.webp"
          alt=""
          width={1170}
          height={180}
          style={{ display: "block", width: "calc(100% + 32px)", maxWidth: "none", height: "auto", margin: "-16px -16px 8px" }}
        />
        <Header />

        {state === "loading" && (
          <div className="text-center py-16">
            <p className="text-base font-semibold text-slate-600">Loading your loan…</p>
            {slow && <p className="text-sm text-slate-400 mt-2">Please wait, this can take up to a minute.</p>}
          </div>
        )}

        {state === "invalid" && (
          <p className="text-center py-16 text-base font-semibold text-slate-600">
            This link is not valid. Please call the office.
          </p>
        )}

        {state === "error" && (
          <div className="text-center py-16">
            <p className="text-base font-semibold text-slate-600 mb-4">Something went wrong. Please try again.</p>
            <button onClick={load} className="px-6 py-3 rounded-xl bg-blue-600 text-white font-bold">Try again</button>
          </div>
        )}

        {state === "ready" && data && (
          <>
            {/* Left: photo + name + loan number, then vehicle number, tenure and Documents. Right: the Payment card (not on closed loans). */}
            <div className={`grid gap-3 mb-4 ${data.closed ? "grid-cols-1" : "grid-cols-[minmax(0,1fr)_138px]"}`}>
              <div className="min-w-0">
                <div className="flex items-start gap-2.5">
                  <PhotoTile url={data.photoUrl} small />
                  <div className="min-w-0 flex-1">
                    {data.customerName && <p className="leading-tight font-black uppercase break-words mb-1" style={{ fontSize: `min(${nameSize(data.customerName)}px, 4.1vw)` }}>{data.customerName}</p>}
                    <p className="text-xs text-slate-500 font-semibold">Loan number</p>
                    <p className="text-[24px] leading-tight font-black">{data.loanNumber}</p>
                  </div>
                </div>
                {data.vehicleNumber && <p className="text-[15px] font-bold mt-2">{data.vehicleNumber}</p>}
                {data.tenureMonths ? <p className="text-[13px] font-semibold text-slate-600 mt-0.5">Tenure: {data.tenureMonths} months</p> : null}
                {data.loanType === "Loan" && data.documents && <div className="mt-2"><DocumentsMenu documents={data.documents} /></div>}
              </div>
              {!data.closed && <PaymentCard />}
            </div>

            {data.closed ? (
              <p className="text-center text-[30px] font-black my-10">Loan Closed</p>
            ) : (
              <>
                {data.pending && (
                  <div className="flex items-center gap-2 rounded-lg bg-red-50 text-red-700 px-3 py-2.5 mb-4 text-[14px] font-bold">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <circle cx="12" cy="12" r="9" /><path d="M12 8v5" /><path d="M12 16.5v.01" />
                    </svg>
                    {days(data.pending.oldestDays)} pending
                  </div>
                )}

                {data.loanType === "DailyLoan" && data.totalCount > 0 && (
                  <div className="rounded-lg bg-slate-100 px-3 py-2.5 mb-4 text-[14px] font-bold">
                    Paid {data.paidCount} of {data.totalCount} EMIs
                  </div>
                )}

                <table className="w-full text-[15px] border-collapse border border-slate-300" style={{ tableLayout: "fixed" }}>
                  <thead>
                    <tr className="bg-slate-100 text-left text-[13px] text-slate-600">
                      <th className="w-[14%] py-2 px-2 font-bold border border-slate-300">EMI</th>
                      <th className="w-[38%] py-2 px-2 font-bold border border-slate-300">Due date</th>
                      <th className="py-2 px-2 font-bold border border-slate-300">Paid date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.emis.map((r) => {
                      const s = statusOf(r);
                      const late = r.state === "overdue" || r.state === "part_overdue";
                      return (
                        <tr key={r.no} className={late ? "bg-red-50" : ""}>
                          <td className="py-3 px-2 border border-slate-300">{r.no}</td>
                          <td className="py-3 px-2 border border-slate-300">{fmtDate(r.dueDate)}</td>
                          <td className={`py-3 px-2 border border-slate-300 ${s.cls}`}>{s.text}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
