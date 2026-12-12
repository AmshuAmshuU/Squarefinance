"use client";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import AuthGuard from "../../../../components/AuthGuard";
import { getLoanById } from "../../../../services/loan.service";
import { getEMIsByLoanId } from "../../../../services/customer";
import { getPhoto } from "../../../../services/photo.service";

// The paper record of a Vehicle loan: one A4 sheet, printed from the loan page.
// Staff write Paid date / OD / Mode / Signature and notes on it by hand.
// Outside /admin on purpose, so no menu, theme or banner gets onto the paper.
// The sheet is drawn 640 x 904 "design pixels" and zoomed up to exactly A4.
const PAGE_W = 640;
const PAGE_H = 904;
const A4_ZOOM = 1.240625;
const ROW_MAX = 20.5; // enough to write two dates for part payments
const ROW_MIN = 17.5; // long tenures shrink to this before moving to a second page

const dmy = (d) =>
  d ? new Date(d).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata" }).replace(/\//g, "-") : "";
const inr = (n) => Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const list = (v) => (Array.isArray(v) ? v : [v]).filter(Boolean).join(", ");

// Header middle: "Dealer: X" with (I=rate, P=fee). Prasad's fee is written as 1k.
const dealerLine = (loan) => {
  const dealer = (loan.vehicleInformation?.dealerName || "").trim();
  const isPrasad = /^prasad+h?$/i.test(dealer);
  const fee = Number(loan.loanTerms?.processingFee || 0);
  return {
    dealer: isPrasad ? "Prasad" : dealer || "N/A",
    rate: loan.loanTerms?.annualInterestRate ?? "",
    fee: isPrasad ? `${+(fee / 1000).toFixed(2)}k` : String(fee),
  };
};

const CSS = `
.lr-screen{min-height:100vh;background:#e2e8f0;padding:10px 0 24px}
.lr-bar{display:flex;gap:10px;justify-content:center;margin:0 8px 10px}
.lr-bar button{font:800 13px Arial,sans-serif;letter-spacing:.08em;text-transform:uppercase;padding:11px 22px;border-radius:12px;border:1px solid #94a3b8;background:#fff;color:#0f172a}
.lr-bar button.lr-go{background:#2563eb;border-color:#2563eb;color:#fff}
.lr-bar button:disabled{opacity:.5}
.lr-page{width:${PAGE_W}px;height:${PAGE_H}px;zoom:var(--lr-zoom);margin:0 auto 10px;background:#fff;color:#111;padding:18px 24px 12px;font-family:Arial,Helvetica,sans-serif;line-height:normal;position:relative;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,.18);box-sizing:border-box}
.lr-page b{font-weight:700}
.lr-hd{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;border-bottom:3px solid #111;padding-bottom:6px}
.lr-ln{font-size:24px;font-weight:900;letter-spacing:.5px;line-height:1}
.lr-dl{font-size:14px;font-weight:700;text-align:center}
.lr-dt{font-size:17px;font-weight:700;text-align:right}
.lr-bd{display:grid;grid-template-columns:1fr 104px;gap:14px;margin-top:8px;position:relative}
.lr-li{font-size:13px;line-height:1.5;min-width:0;overflow-wrap:anywhere}
.lr-vn{position:absolute;left:50%;top:0;transform:translateX(-50%);white-space:nowrap;font-size:13px;line-height:1.5}
.lr-ph{width:104px;height:122px;border:1.5px solid #111;display:flex;align-items:center;justify-content:center;font-size:11px;color:#777;text-align:center;background:#f3f4f6;overflow:hidden}
.lr-ph img{width:100%;height:100%;object-fit:cover}
.lr-wrap{display:flex;gap:12px;margin-top:10px;align-items:flex-start}
.lr-page table{border-collapse:collapse;font-size:11px;flex:none;table-layout:fixed;width:405px}
.lr-page th,.lr-page td{border:1px solid #111;padding:0 4px;height:var(--lr-row);line-height:calc(var(--lr-row) - 1.5px);white-space:nowrap;overflow:hidden;text-align:center;color:#111}
.lr-page th{background:#e5e7eb;font-weight:700;height:19px;line-height:17px}
.lr-notes{flex:1;align-self:stretch;border:1px solid #111}
.lr-notes div{font-size:11px;font-weight:700;padding:2px 6px;border-bottom:1px solid #111;background:#e5e7eb;line-height:17px;text-align:center}
.lr-page *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
@media print{
  @page{size:A4;margin:0}
  html,body{background:#fff!important;margin:0!important;padding:0!important;min-height:0!important}
  body::before,body::after,html::before,html::after{display:none!important}
  body>*:not(.lr-screen):not(:has(.lr-screen)){display:none!important}
  .lr-screen{min-height:0;background:#fff;padding:0}
  .lr-bar{display:none}
  .lr-page{zoom:${A4_ZOOM};margin:0;box-shadow:none}
  .lr-page+.lr-page{break-before:page}
}
`;

const EmiTable = ({ rows }) => (
  <div className="lr-wrap">
    <table>
      <colgroup>
        {[32, 66, 99, 44, 88, 76].map((w, i) => (
          <col key={i} style={{ width: w }} />
        ))}
      </colgroup>
      <thead>
        <tr>
          {["EMI", "Due date", "Paid date", "OD", "Mode", "Signature"].map((h) => (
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
            <td />
          </tr>
        ))}
      </tbody>
    </table>
    <div className="lr-notes">
      <div>NOTES</div>
    </div>
  </div>
);

const LoanRecordPage = () => {
  const { id } = useParams();
  const router = useRouter();
  const [data, setData] = useState(null); // { loan, rows, photoUrl }
  const [error, setError] = useState("");
  const [layout, setLayout] = useState(null); // { rowHeight, firstPageRows }
  const [photoDone, setPhotoDone] = useState(false);
  const [zoom, setZoom] = useState(1);
  const firstPage = useRef(null);
  const printed = useRef(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [loanRes, emiRes, photoRes] = await Promise.all([
          getLoanById(id),
          getEMIsByLoanId(id),
          getPhoto("Loan", id).catch(() => null), // no photo must not stop the printout
        ]);
        if (!alive) return;
        const loan = loanRes.data;
        const emis = [...(emiRes.data || [])].sort((a, b) => a.emiNumber - b.emiNumber);
        const rows = emis.length
          ? emis.map((e) => ({ no: e.emiNumber, due: dmy(e.dueDate) }))
          : Array.from({ length: Number(loan.loanTerms?.tenureMonths) || 0 }, (_, i) => ({ no: i + 1, due: "" }));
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

  // Fit the page to the screen (printing always uses the true A4 size).
  useEffect(() => {
    const fit = () => setZoom(Math.min(A4_ZOOM, (window.innerWidth - 16) / PAGE_W));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  // Row height: whatever is left under the customer details, shared by all EMIs.
  // A long address leaves less room; a very long tenure carries on to page 2.
  useLayoutEffect(() => {
    if (!data || !firstPage.current) return;
    const page = firstPage.current.getBoundingClientRect();
    const head = firstPage.current.querySelector("thead").getBoundingClientRect();
    const used = ((head.bottom - page.top) * PAGE_H) / page.height;
    const room = PAGE_H - used - 16;
    const n = data.rows.length || 1;
    const fitsOnOne = n * ROW_MIN <= room;
    setLayout({
      rowHeight: fitsOnOne ? Math.floor(Math.min(ROW_MAX, room / n) * 4) / 4 : ROW_MAX,
      firstPageRows: fitsOnOne ? n : Math.floor(room / ROW_MAX),
    });
  }, [data, zoom]);

  // Open the print box by itself, once the sheet and the photo are ready.
  useEffect(() => {
    if (!data || !layout || !photoDone || printed.current) return;
    const t = setTimeout(() => {
      printed.current = true;
      document.title = `Loan ${data.loan.loanTerms?.loanNumber} record`;
      window.print();
    }, 400);
    return () => clearTimeout(t);
  }, [data, layout, photoDone]);

  const back = () => (window.history.length > 1 ? router.back() : router.replace(`/admin/loans/${id}`));
  const ready = !!data && !!layout && photoDone;

  const renderSheet = () => {
    const { loan, rows, photoUrl } = data;
    const terms = loan.loanTerms || {};
    const person = loan.customerDetails || {};
    const vehicle = loan.vehicleInformation || {};
    const d = dealerLine(loan);
    const first = layout ? rows.slice(0, layout.firstPageRows) : rows;
    const rest = layout ? rows.slice(layout.firstPageRows) : [];
    const header = (
      <div className="lr-hd">
        <div className="lr-ln">LOAN {terms.loanNumber}</div>
        <div className="lr-dl">
          Dealer: {d.dealer}
          <br />
          <span style={{ fontWeight: 400 }}>
            (I={d.rate}, P={d.fee})
          </span>
        </div>
        <div className="lr-dt">{dmy(loan.status?.createdAt)}</div>
      </div>
    );
    return (
      <div style={{ "--lr-row": `${layout?.rowHeight || ROW_MAX}px`, "--lr-zoom": zoom }}>
        <div className="lr-page" ref={firstPage}>
          {header}
          <div className="lr-bd">
            <div className="lr-vn">
              {vehicle.vehicleNumber && <b>{vehicle.vehicleNumber}</b>}
              {vehicle.modelYear ? ` (${vehicle.modelYear})` : ""}
            </div>
            <div className="lr-li">
              {/* The name keeps to the left half so it never runs into the vehicle number */}
              <div style={{ maxWidth: 200 }}>
                <b>Name:</b> {person.customerName}
              </div>
              <div>
                <b>Amount:</b> {inr(terms.principalAmount)}
              </div>
              <div>
                <b>Mobile numbers:</b> {list(person.mobileNumbers)}
              </div>
              <div>
                <b>Given date:</b> {dmy(terms.dateLoanDisbursed)}
              </div>
              <div>
                <b>EMI:</b> {inr(terms.monthlyEMI)} &nbsp;&nbsp;&nbsp; <b>Tenure:</b> {terms.tenureMonths} months
              </div>
              <div>
                <b>Address:</b> {person.address}
              </div>
              <div>
                <b>Guarantor:</b> {person.guarantorName} {list(person.guarantorMobileNumbers)}
              </div>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <div className="lr-ph">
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
          <EmiTable rows={first} />
        </div>
        {rest.length > 0 && (
          <div className="lr-page">
            {header}
            <div style={{ fontSize: 13, marginTop: 8 }}>
              <b>Name:</b> {person.customerName} &nbsp;&nbsp;&nbsp; <b>{vehicle.vehicleNumber}</b>
            </div>
            <EmiTable rows={rest} />
          </div>
        )}
      </div>
    );
  };

  return (
    <AuthGuard>
      <style>{CSS}</style>
      <div className="lr-screen">
        <div className="lr-bar">
          <button type="button" onClick={back}>
            ← Back
          </button>
          <button type="button" className="lr-go" disabled={!ready} onClick={() => window.print()}>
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

export default LoanRecordPage;
