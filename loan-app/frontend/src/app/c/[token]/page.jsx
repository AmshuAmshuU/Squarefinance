"use client";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Logo from "../../../components/Logo";
import { getCustomerPage } from "../../../services/customerApp.service";

// The customer's own page, opened from the permanent link (no login, no staff
// screens). Shows ONLY: customer name, loan number, vehicle number (vehicle loans), photo and
// the EMI table with no amounts anywhere. Nothing on it can be edited.
// Always light colours, English for now (Kannada text comes later).
const OFFICE_PHONE = "9900900007";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const thisYear = Number(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 4));

// "2026-09-28" -> "28 Sep" (the year is added only when it is not this year)
const fmtDate = (ymd) => {
  if (!ymd) return "";
  const [y, m, d] = ymd.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}${y === thisYear ? "" : ` ${String(y).slice(2)}`}`;
};
const days = (n) => `${n} day${n === 1 ? "" : "s"}`;

const statusOf = (r) => {
  switch (r.state) {
    case "paid": return { text: r.paidDate ? `Paid on ${fmtDate(r.paidDate)}` : "Paid", cls: "text-emerald-600" };
    case "waiting": return { text: "Waiting for approval", cls: "text-amber-600" };
    case "overdue": return { text: "Pending", cls: "text-red-600 font-bold" };
    case "part_overdue": return { text: "Part paid", cls: "text-red-600 font-bold" };
    case "part": return { text: "Part paid", cls: "text-amber-600" };
    case "due_today": return { text: "Due today", cls: "text-amber-600 font-bold" };
    default: return { text: "Upcoming", cls: "text-slate-500" };
  }
};

const Header = () => (
  <div className="flex items-center justify-between gap-2 pb-3 mb-4 border-b border-slate-200">
    <div className="flex items-center gap-2 min-w-0">
      <Logo size="sm" />
      <div className="text-[13px] font-bold tracking-wide leading-tight text-slate-900">SQUARE<br />FINANCE</div>
    </div>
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
  </div>
);

const PhotoTile = ({ url }) => {
  // If the picture cannot be loaded for any reason, show the grey silhouette instead of an empty box
  const [broken, setBroken] = useState(false);
  return (
  <div className="w-[62px] h-[80px] shrink-0 rounded-lg border border-slate-300 bg-slate-200 text-slate-400 overflow-hidden flex items-center justify-center">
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
            <div className="flex items-center gap-3 mb-4">
              <PhotoTile url={data.photoUrl} />
              <div className="min-w-0">
                {data.customerName && <p className="text-[19px] leading-snug font-black uppercase break-words mb-1">{data.customerName}</p>}
                <p className="text-xs text-slate-500 font-semibold">Loan number</p>
                <p className="text-[26px] leading-tight font-black">{data.loanNumber}</p>
                {data.vehicleNumber && <p className="text-[15px] font-bold mt-0.5">{data.vehicleNumber}</p>}
              </div>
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

                <table className="w-full text-[13px] border-collapse" style={{ tableLayout: "fixed" }}>
                  <thead>
                    <tr className="text-xs text-slate-500 text-left">
                      <th className="w-[14%] py-1.5 px-1 font-semibold border-b border-slate-300">EMI</th>
                      <th className="w-[26%] py-1.5 px-1 font-semibold border-b border-slate-300">Due date</th>
                      <th className="py-1.5 px-1 font-semibold border-b border-slate-300">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.emis.map((r) => {
                      const s = statusOf(r);
                      const late = r.state === "overdue" || r.state === "part_overdue";
                      return (
                        <tr key={r.no} className={late ? "bg-red-50" : ""}>
                          <td className="py-2.5 px-1 border-b border-slate-100">{r.no}</td>
                          <td className="py-2.5 px-1 border-b border-slate-100">{fmtDate(r.dueDate)}</td>
                          <td className={`py-2.5 px-1 border-b border-slate-100 ${s.cls}`}>{s.text}</td>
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
