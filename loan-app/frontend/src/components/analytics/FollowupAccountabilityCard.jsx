"use client";
import React, { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import TenureOverMark from "../TenureOverMark";
import ForSeizingMark from "../ForSeizingMark";
import { getFollowupDashboardSummary, changeFollowupStatus } from "../../services/loan.service";
import FollowupStatusPill from "../FollowupStatusPill";
import ConfirmationModal from "../ConfirmationModal";
import SeizingNoticePopup from "../SeizingNoticePopup";
import { useToast } from "../../context/ToastContext";
import { getUserFromToken } from "../../utils/auth";
import { PhoneCall, AlertTriangle, Loader2, ChevronDown, Pencil } from "lucide-react";
import ContactActionMenu from "../ContactActionMenu";
import FollowupEditModal from "../FollowupEditModal";
import CallRecordControl, { useCallRecordEvents, LOAN_MODEL_BY_TYPE } from "../CallRecordControl";
import ListPhoto from "../ListPhoto";
import { readSnapshot, useListMemory } from "../../utils/backNavigation";

// Loan number links open the loan directly in modify mode - staff coming
// from a follow-up call almost always need to edit something (log the
// response, update a number), not just look at the profile.
const LOAN_TYPE_ROUTES = {
  Vehicle: "/admin/loans/edit",
  Weekly: "/admin/weekly-loans/edit",
  Daily: "/admin/daily-loans/edit",
  Interest: "/admin/interest-loan/edit",
};

const formatDate = (d) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "Never";

const FollowupAccountabilityCard = () => {
  // Which list was open and how far down the page was - restored only when coming back via a loan's Back button
  const [saved] = useState(() => readSnapshot("/admin/dashboard"));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [data, setData] = useState({ today: { count: 0, items: [] }, stale: { count: 0, items: [] } });
  const [activeTab, setActiveTab] = useState(saved?.activeTab ?? null); // null | "today" | "stale"
  useListMemory("/admin/dashboard", { activeTab }, !loading);

  // The open list scrolls inside its own box - remember how far down it was
  const listBoxRef = useRef(null);
  const innerScrollRef = useRef(null);
  if (innerScrollRef.current === null) {
    let top = 0;
    try {
      if (saved) top = Number(sessionStorage.getItem("sf_dash_inner_scroll")) || 0;
    } catch {}
    innerScrollRef.current = top; // 0 = nothing to restore
  }
  const onListScroll = (e) => {
    if (innerScrollRef.current > 0) return; // still waiting to restore
    try {
      sessionStorage.setItem("sf_dash_inner_scroll", String(Math.round(e.currentTarget.scrollTop)));
    } catch {}
  };
  useEffect(() => {
    if (loading || !activeTab || !listBoxRef.current || innerScrollRef.current <= 0) return;
    const top = innerScrollRef.current;
    innerScrollRef.current = 0;
    requestAnimationFrame(() => {
      if (listBoxRef.current) listBoxRef.current.scrollTop = top;
    });
  }, [loading, activeTab]);
  const [activeContactMenu, setActiveContactMenu] = useState(null); // { number, name, type, x, y }
  const [editingLoan, setEditingLoan] = useState(null);

  // quiet = refresh the rows in place (after a status change) without the list closing or jumping
  const fetchSummary = useCallback(async (quiet = false) => {
    try {
      if (quiet !== true) setLoading(true);
      const res = await getFollowupDashboardSummary();
      if (res.data) {
        setData(res.data);
      }
    } catch (err) {
      setError(err.message || "Failed to load follow-up summary");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSummary();
  }, [fetchSummary]);

  // Patches one loan's call record in both lists (own change or a live
  // update from another employee's call).
  const patchCallRecord = useCallback(({ loanId, loanModel, record, count }) => {
    const patch = (items) =>
      items.map((i) =>
        String(i._id) === String(loanId) && LOAN_MODEL_BY_TYPE[i.loanType] === loanModel
          ? { ...i, callRecord: record, ...(count !== undefined && { callCount: count }) }
          : i,
      );
    setData((prev) => ({
      today: { ...prev.today, items: patch(prev.today.items) },
      stale: { ...prev.stale, items: patch(prev.stale.items) },
    }));
  }, []);
  useCallRecordEvents(patchCallRecord);

  // Status pill: same rules as the loan page - a confirm step, the customer notice before "For Seizing",
  // and (for everyone except the Super Admin) an approval request. The server enforces all of it.
  const { showToast } = useToast();
  const [statusAsk, setStatusAsk] = useState(null); // { item, to }
  const [noticeAsk, setNoticeAsk] = useState(null); // the row being marked For Seizing
  const [noticeBusy, setNoticeBusy] = useState(false);
  const isSuperAdmin = getUserFromToken()?.role === "SUPER_ADMIN";
  const pickStatus = (item, to) => {
    if (to === null) return showToast("A status change for this loan is waiting for Super Admin approval", "info");
    if (to === "For Seizing") return setNoticeAsk(item);
    setStatusAsk({ item, to });
  };
  const applyStatus = async (item, to, notice) => {
    try {
      const res = await changeFollowupStatus(item._id, to, notice);
      showToast(res.message || "Done", "success");
      await fetchSummary(true);
      return true;
    } catch (err) {
      showToast(err.message || "Could not change the status", "error");
      return false;
    }
  };

  const toggleTab = (tab) => {
    // a different list starts at the top
    try {
      sessionStorage.setItem("sf_dash_inner_scroll", "0");
    } catch {}
    setActiveTab((prev) => (prev === tab ? null : tab));
  };

  const activeItems = activeTab ? data[activeTab]?.items || [] : [];

  // Total owed right now in each list (the bracket figure of every row: EMIs due today or earlier, balance only),
  // with a small tap-to-open split by loan type. Display only.
  const [openSplit, setOpenSplit] = useState({ today: false, stale: false });
  const totalsOf = (items) => {
    const by = { Vehicle: 0, Weekly: 0, Daily: 0, Interest: 0 };
    let total = 0;
    for (const i of items || []) {
      const v = Number(i.totalDueNow) || 0;
      total += v;
      if (by[i.loanType] !== undefined) by[i.loanType] += v;
    }
    return { total, split: Object.entries(by).filter(([, v]) => v > 0) };
  };
  const renderTotal = (tab) => {
    const { total, split } = totalsOf(data[tab]?.items);
    const open = openSplit[tab];
    const cls = "text-[10px] font-bold text-slate-400 uppercase tracking-widest";
    return (
      <div className="mt-1">
        <span
          role="button"
          tabIndex={0}
          onClick={(e) => {
            e.stopPropagation(); // only the split opens - the list below stays as it is
            if (split.length) setOpenSplit((p) => ({ ...p, [tab]: !p[tab] }));
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              if (split.length) setOpenSplit((p) => ({ ...p, [tab]: !p[tab] }));
            }
          }}
          className={`${cls} inline-flex items-center gap-1 cursor-pointer`}
        >
          ₹{total.toLocaleString("en-IN")}
          {split.length > 0 && <ChevronDown className={`w-3 h-3 transition-transform ${open ? "rotate-180" : ""}`} />}
        </span>
        {open && (
          <div className="mt-0.5">
            {split.map(([type, v]) => (
              <p key={type} className={`${cls} flex justify-between gap-2 max-w-[140px]`}>
                <span>{type}</span>
                <span>₹{v.toLocaleString("en-IN")}</span>
              </p>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="bg-white rounded-3xl border border-slate-200 shadow-xl shadow-slate-100/50 overflow-hidden">
      <div className="px-5 py-3 border-b border-slate-100 bg-slate-50/30">
        <h3 className="text-lg font-black text-slate-900 tracking-tight">Followup Accountability</h3>
      </div>

      {loading ? (
        <div className="p-12 flex flex-col items-center justify-center">
          <Loader2 className="w-8 h-8 text-primary animate-spin mb-4" />
          <p className="text-slate-400 font-black text-[10px] uppercase tracking-widest">Loading...</p>
        </div>
      ) : error ? (
        <div className="p-8 text-center text-red-500 text-xs font-bold uppercase tracking-tight">{error}</div>
      ) : (
        <>
          <div className="grid grid-cols-2 divide-x divide-slate-100">
            <button
              onClick={() => toggleTab("today")}
              className={`px-3 py-2.5 text-left transition-colors flex flex-col justify-start ${activeTab === "today" ? "bg-blue-50" : "hover:bg-slate-50"}`}
            >
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-blue-50 text-blue-600">
                  <PhoneCall className="w-4 h-4" />
                </div>
                <p className="text-2xl font-black text-slate-900 leading-none">{data.today.count}</p>
                <ChevronDown
                  className={`w-4 h-4 ml-auto text-slate-300 transition-transform ${activeTab === "today" ? "rotate-180" : ""}`}
                />
              </div>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1.5">Followups today</p>
              {renderTotal("today")}
            </button>

            <button
              onClick={() => toggleTab("stale")}
              className={`px-3 py-2.5 text-left transition-colors flex flex-col justify-start ${activeTab === "stale" ? "bg-red-50" : "hover:bg-slate-50"}`}
            >
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-red-50 text-red-600">
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <p className="text-2xl font-black text-slate-900 leading-none">{data.stale.count}</p>
                <ChevronDown
                  className={`w-4 h-4 ml-auto text-slate-300 transition-transform ${activeTab === "stale" ? "rotate-180" : ""}`}
                />
              </div>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1.5">Old followups pending</p>
              {renderTotal("stale")}
            </button>
          </div>

          {activeTab && (
            <div className="border-t border-slate-100">
              {activeItems.length === 0 ? (
                <div className="p-8 text-center">
                  <p className="text-slate-400 font-black text-[10px] uppercase tracking-widest">
                    {activeTab === "today" ? "No followups scheduled for today" : "Nothing pending without a followup date"}
                  </p>
                </div>
              ) : (
                <div ref={listBoxRef} onScroll={onListScroll} className="overflow-x-auto max-h-[480px] overflow-y-auto">
                  <table className="w-full text-left">
                    <thead className="sticky top-0 bg-white">
                      <tr className="border-b border-slate-100">
                        <th className="pl-3 pr-2 sm:px-3 py-2.5 text-[9px] font-black text-slate-400 uppercase tracking-widest">Loan</th>
                        <th className="px-1.5 sm:px-3 py-2.5 text-[9px] font-black text-slate-400 uppercase tracking-widest">Mobile</th>
                        <th className="pl-1.5 pr-1 sm:px-3 py-2.5 text-[9px] font-black text-slate-400 uppercase tracking-widest">Call record</th>
                        <th className="px-0 sm:px-3 py-2.5 text-[9px] font-black text-slate-400 uppercase tracking-widest text-center w-[47px] min-w-[47px] sm:w-[64px] sm:min-w-[64px]">Photo</th>
                        <th className="px-3 py-2.5 text-[9px] font-black text-slate-400 uppercase tracking-widest">Pending</th>
                        <th className="px-3 py-2.5 text-[9px] font-black text-slate-400 uppercase tracking-widest">Response &amp; followup</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-50">
                      {activeItems.map((item) => (
                        <tr key={item._id} className="hover:bg-slate-50 transition-colors group">
                          <td className={`pl-3 pr-2 sm:px-3 ${item.loanType === "Vehicle" && item.vehicleNumber ? "py-2" : "py-2.5"}`}>
                            {/* Phones: Loan takes all the width left of the three locked columns (Mobile 88px, Call record
                                80px, Photo 47px), so the photo ends flush with the card's right edge. 100vw - 272px = screen
                                width minus page margins, those three columns and this cell's own padding. */}
                            <div className="w-[max(96px,calc(100vw-272px))] sm:w-auto">
                              <div className="flex items-center gap-[3px] sm:gap-1.5">
                                <Link prefetch={false}
                                  href={`${LOAN_TYPE_ROUTES[item.loanType] || "/admin/loans/edit"}/${item._id}`}
                                  className="text-xs font-black text-primary group-hover:underline"
                                >
                                  {item.loanNumber}
                                </Link>
                                <TenureOverMark show={item.tenureOver} />
                                <ForSeizingMark show={item.forSeizing} />
                                {item.loanType === "Vehicle" && (
                                  <FollowupStatusPill status={item.status} waiting={item.statusPending} onPick={(to) => pickStatus(item, to)} />
                                )}
                              </div>
                              <p className="text-[10px] font-bold text-slate-500 mt-0.5 sm:max-w-[110px] truncate">
                                {item.customerName || "-"}
                              </p>
                              {/* Vehicle loans only: the number sits right under the name, same size and colour, without making the row taller */}
                              {item.loanType === "Vehicle" && item.vehicleNumber && (
                                <p className="text-[10px] leading-[11px] font-bold italic text-slate-500 sm:max-w-[110px] truncate">
                                  ({item.vehicleNumber})
                                </p>
                              )}
                            </div>
                          </td>
                          <td className="px-1.5 sm:px-3 py-2.5">
                            <div className="flex flex-col gap-0.5 w-[76px] sm:w-auto">
                              {(item.mobileNumbers || []).length > 0 ? (
                                item.mobileNumbers.map((num, idx) => (
                                  <button
                                    key={idx}
                                    onClick={(e) => {
                                      const rect = e.currentTarget.getBoundingClientRect();
                                      setActiveContactMenu({
                                        number: num,
                                        name: item.customerName,
                                        type: "Applicant",
                                        x: rect.left,
                                        y: rect.bottom,
                                      });
                                    }}
                                    className="text-xs font-bold text-blue-500 tracking-tight hover:text-primary transition-colors text-left"
                                  >
                                    {num}
                                  </button>
                                ))
                              ) : (
                                <span className="text-xs font-bold text-slate-500">-</span>
                              )}
                            </div>
                          </td>
                          {/* py-1 (not py-2.5): the extra "Calls - N" line must not make the row taller than the photo tile sets it */}
                          <td className="pl-1.5 pr-1 sm:px-3 py-1">
                            <div className="w-[70px] sm:w-auto">
                              <CallRecordControl
                                loanId={item._id}
                                loanModel={LOAN_MODEL_BY_TYPE[item.loanType]}
                                record={item.callRecord}
                                count={item.callCount}
                                onChange={(record, count) =>
                                  patchCallRecord({ loanId: item._id, loanModel: LOAN_MODEL_BY_TYPE[item.loanType], record, count })
                                }
                              />
                            </div>
                          </td>
                          <td className="px-0 py-[3px] w-[47px] min-w-[47px] sm:w-[64px] sm:min-w-[64px] text-center align-middle">
                            <ListPhoto compact url={item.photoThumbUrl} />
                          </td>
                          <td className="px-3 py-1 whitespace-nowrap">
                            {item.pendingAmount > 0 ? (
                              <>
                                <p className="text-xs font-black text-red-500">
                                  ₹{item.pendingAmount.toLocaleString("en-IN")}
                                </p>
                                <p className="text-[9px] font-bold text-slate-400 mt-0.5">
                                  Due {formatDate(item.pendingDueDate)}
                                </p>
                                {/* Total owed right now (every EMI due today or earlier, balance only) - just a quick figure for calls */}
                                {item.totalDueNow > 0 && (
                                  <p className="text-[9px] font-bold text-slate-400 mt-0.5">
                                    (₹{item.totalDueNow.toLocaleString("en-IN")})
                                  </p>
                                )}
                              </>
                            ) : item.dueTodayAmount > 0 ? (
                              <>
                                <p className="text-xs font-black text-amber-600">
                                  ₹{item.dueTodayAmount.toLocaleString("en-IN")}
                                </p>
                                <p className="text-[9px] font-bold text-amber-500 mt-0.5">Today</p>
                              </>
                            ) : (
                              <span className="text-xs font-bold text-slate-300">-</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex items-start gap-1.5 max-w-[180px]">
                              <div className="min-w-0">
                                <p className="text-[11px] font-bold text-slate-600 truncate">
                                  {item.clientResponse || "-"}
                                </p>
                                <p className="text-[9px] font-bold text-slate-400 mt-0.5">
                                  Followup {formatDate(item.nextFollowUpDate)}
                                </p>
                              </div>
                              <button
                                onClick={() => setEditingLoan(item)}
                                className="flex-none w-5 h-5 flex items-center justify-center rounded-md bg-blue-50 text-primary hover:bg-blue-100 transition-colors"
                                aria-label="Edit response and followup date"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}

      <ContactActionMenu
        contact={activeContactMenu}
        onClose={() => setActiveContactMenu(null)}
      />

      <ConfirmationModal
        isOpen={!!statusAsk}
        title="Change status?"
        message={
          statusAsk
            ? `Loan ${statusAsk.item.loanNumber}: ${statusAsk.item.status} → ${statusAsk.to}.${isSuperAdmin ? "" : " This goes to the Super Admin for approval."}`
            : ""
        }
        onClose={() => setStatusAsk(null)}
        onConfirm={() => {
          const { item, to } = statusAsk;
          setStatusAsk(null);
          applyStatus(item, to);
        }}
      />
      {noticeAsk && (
        <SeizingNoticePopup
          loan={{ customerName: noticeAsk.customerName, vehicleNumber: noticeAsk.vehicleNumber, mobileNumbers: noticeAsk.mobileNumbers }}
          confirming={noticeBusy}
          onClose={() => setNoticeAsk(null)}
          onConfirm={async (notice) => {
            setNoticeBusy(true);
            await applyStatus(noticeAsk, "For Seizing", notice);
            setNoticeBusy(false);
            setNoticeAsk(null);
          }}
        />
      )}
      {editingLoan && (
        <FollowupEditModal
          loan={editingLoan}
          onClose={() => setEditingLoan(null)}
          onSaved={() => {
            setEditingLoan(null);
            fetchSummary();
          }}
        />
      )}
    </div>
  );
};

export default FollowupAccountabilityCard;
