"use client";
import React, { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import AuthGuard from "../../../../components/AuthGuard";
import { getWeeklyLoanById, getWeeklyLoanEMIs } from "../../../../services/weeklyLoan.service";
import { getPhoto } from "../../../../services/photo.service";

// The paper record of a WEEKLY loan, printed from the loan page. Half-size
// (A5 portrait, 148 x 210 mm) because the weekly record book is half the size
// of the vehicle one. Staff write Paid date / Mode / Signature and notes by hand
// (no OD column - weekly loans never carry OD). Outside /admin on purpose, so
// no menu, theme or banner gets onto the paper. Drawn 451 x 639 "design pixels"
// and zoomed up to exactly A5. Same idea as the vehicle sheet: app/print/loan/[id].
const PAGE_W = 451;
const PAGE_H = 639;
const A5_ZOOM = 1.2403;

const dmy = (d) =>
  d ? new Date(d).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata" }).replace(/\//g, "-") : "";
const inr = (n) => Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const list = (v) => (Array.isArray(v) ? v : [v]).filter(Boolean).join(", ");

const CSS = `
.lw-screen{min-height:100vh;background:#e2e8f0;padding:10px 0 24px}
.lw-bar{display:flex;gap:10px;justify-content:center;margin:0 8px 10px}
.lw-bar button{font:800 13px Arial,sans-serif;letter-spacing:.08em;text-transform:uppercase;padding:11px 22px;border-radius:12px;border:1px solid #94a3b8;background:#fff;color:#0f172a}
.lw-bar button.lw-go{background:#2563eb;border-color:#2563eb;color:#fff}
.lw-bar button:disabled{opacity:.5}
.lw-page{width:${PAGE_W}px;height:${PAGE_H}px;zoom:var(--lw-zoom);margin:0 auto 10px;background:#fff;color:#111;padding:16px 16px 14px;font-family:Arial,Helvetica,sans-serif;line-height:normal;position:relative;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,.18);box-sizing:border-box;display:flex;flex-direction:column}
.lw-page b{font-weight:700}
.lw-hd{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid #111;padding-bottom:6px}
.lw-ln{font-size:24px;font-weight:900;letter-spacing:.5px;line-height:1}
.lw-dt{font-size:17px;font-weight:700}
.lw-bd{display:grid;grid-template-columns:1fr 96px;gap:12px;margin-top:8px}
.lw-li{font-size:13px;line-height:1.5;min-width:0;overflow-wrap:anywhere}
.lw-ph{width:96px;height:114px;border:1.5px solid #111;display:flex;align-items:center;justify-content:center;font-size:11px;color:#777;text-align:center;background:#f3f4f6;overflow:hidden}
.lw-ph img{width:100%;height:100%;object-fit:cover}
.lw-page table{border-collapse:collapse;font-size:11px;table-layout:fixed;width:100%;margin-top:10px;flex:none}
.lw-page th,.lw-page td{border:1px solid #111;padding:0 4px;height:var(--lw-row);line-height:calc(var(--lw-row) - 1.5px);white-space:nowrap;overflow:hidden;text-align:center;color:#111}
.lw-page th{background:#e5e7eb;font-weight:700;height:19px;line-height:17px}
.lw-notes{flex:1;border:1px solid #111;margin-top:10px;display:flex;flex-direction:column;min-height:30px}
.lw-notes div{font-size:11px;font-weight:700;padding:2px 6px;border-bottom:1px solid #111;background:#e5e7eb;line-height:17px;text-align:center}
.lw-page *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
@media print{
  @page{size:A5;margin:0}
  html,body{background:#fff!important;margin:0!important;padding:0!important;min-height:0!important}
  body::before,body::after,html::before,html::after{display:none!important}
  body>*:not(.lw-screen):not(:has(.lw-screen)){display:none!important}
  .lw-screen{min-height:0;background:#fff;padding:0}
  .lw-bar{display:none}
  .lw-page{zoom:${A5_ZOOM};margin:0;box-shadow:none}
}
`;

const WeeklyRecordPage = () => {
  const { id } = useParams();
  const router = useRouter();
  const [data, setData] = useState(null); // { loan, rows, photoUrl }
  const [error, setError] = useState("");
  const [photoDone, setPhotoDone] = useState(false);
  const [zoom, setZoom] = useState(1);
  const printed = useRef(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [loanRes, emiRes, photoRes] = await Promise.all([
          getWeeklyLoanById(id),
          getWeeklyLoanEMIs(id),
          getPhoto("WeeklyLoan", id).catch(() => null), // no photo must not stop the printout
        ]);
        if (!alive) return;
        const loan = loanRes.data;
        const emis = [...(emiRes.data || [])].sort((a, b) => a.emiNumber - b.emiNumber);
        const rows = emis.length
          ? emis.map((e) => ({ no: e.emiNumber, due: dmy(e.dueDate) }))
          : Array.from({ length: Number(loan.totalEmis) || 0 }, (_, i) => ({ no: i + 1, due: "" }));
        const photoUrl = photoRes?.data?.fullUrl || "";
        setData({ loan, rows, photoUrl });
        if (!photoUrl) setPhotoDone(true);
      } catch (e) {
        if (alive) setError(e.message || "Could not load this loan");
      }
    })();
    return () => {
      alive = false;
    };
  }, [id]);

  // Fit the page to the screen (printing always uses the true A5 size).
  useEffect(() => {
    const fit = () => setZoom(Math.min(A5_ZOOM, (window.innerWidth - 16) / PAGE_W));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  // Open the print box by itself, once the sheet and the photo are ready.
  useEffect(() => {
    if (!data || !photoDone || printed.current) return;
    const t = setTimeout(() => {
      printed.current = true;
      document.title = `Loan ${data.loan.loanNumber} record`;
      window.print();
    }, 400);
    return () => clearTimeout(t);
  }, [data, photoDone]);

  const back = () => (window.history.length > 1 ? router.back() : router.replace(`/admin/weekly-loans/${id}`));
  const ready = !!data && photoDone;

  const renderSheet = () => {
    const { loan, rows, photoUrl } = data;
    const n = rows.length || 1;
    // Weekly loans have 10 EMIs: tall rows so two dates fit. Longer ones get shorter rows.
    const rowH = n <= 12 ? 26 : n <= 16 ? 22 : 18;
    return (
      <div style={{ "--lw-row": `${rowH}px`, "--lw-zoom": zoom }}>
        <div className="lw-page">
          <div className="lw-hd">
            <div className="lw-ln">LOAN {loan.loanNumber}</div>
            <div className="lw-dt">{dmy(loan.createdAt)}</div>
          </div>
          <div className="lw-bd">
            <div className="lw-li">
              <div>
                <b>Name:</b> {loan.customerName}
              </div>
              <div>
                <b>Amount:</b> {inr(loan.disbursementAmount)}
              </div>
              <div>
                <b>Mobile numbers:</b> {list(loan.mobileNumbers)}
              </div>
              <div>
                <b>Given date:</b> {dmy(loan.dateLoanDisbursed || loan.startDate)}
              </div>
              <div>
                <b>EMI:</b> {inr(loan.emiAmount)} &nbsp;&nbsp; <b>Tenure:</b> {loan.totalEmis} weeks
              </div>
              {loan.address && (
                <div>
                  <b>Address:</b> {loan.address}
                </div>
              )}
              {(loan.guarantorName || list(loan.guarantorMobileNumbers)) && (
                <div>
                  <b>Guarantor:</b> {loan.guarantorName} {list(loan.guarantorMobileNumbers)}
                </div>
              )}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <div className="lw-ph">
                {photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={photoUrl}
                    alt="Customer"
                    ref={(el) => el?.complete && setPhotoDone(true)}
                    onLoad={() => setPhotoDone(true)}
                    onError={() => setPhotoDone(true)}
                  />
                ) : (
                  <span>
                    Customer
                    <br />
                    photo
                  </span>
                )}
              </div>
            </div>
          </div>
          <table>
            <colgroup>
              {[30, 68, 102, 110, 109].map((w, i) => (
                <col key={i} style={{ width: w }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                {["EMI", "Due date", "Paid date", "Mode", "Signature"].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.no}>
                  <td>{r.no}</td>
                  <td>{r.due}</td>
                  <td />
                  <td />
                  <td />
                </tr>
              ))}
            </tbody>
          </table>
          <div className="lw-notes">
            <div>NOTES</div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <AuthGuard>
      <style>{CSS}</style>
      <div className="lw-screen">
        <div className="lw-bar">
          <button type="button" onClick={back}>
            ← Back
          </button>
          <button type="button" className="lw-go" disabled={!ready} onClick={() => window.print()}>
            Print
          </button>
        </div>
        {error && <p style={{ textAlign: "center", color: "#b91c1c", font: "700 14px Arial" }}>{error}</p>}
        {!data && !error && <p style={{ textAlign: "center", color: "#475569", font: "700 14px Arial" }}>Preparing the sheet…</p>}
        {data && renderSheet()}
      </div>
    </AuthGuard>
  );
};

export default WeeklyRecordPage;
