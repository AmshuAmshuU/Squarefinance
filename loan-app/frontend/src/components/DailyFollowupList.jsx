"use client";
import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { format } from "date-fns";
import { getDailyFollowupLoans, deleteDailyLoan } from "../services/dailyLoan.service";
import Pagination from "./Pagination";
import { useToast } from "../context/ToastContext";
import TableActionMenu from "./TableActionMenu";
import ContactActionMenu from "./ContactActionMenu";
import { getUserFromToken } from "../utils/auth";
import { getTodayIST } from "../utils/dateUtils";
import { useUI } from "../context/UIContext";

const DailyFollowupList = () => {
  const router = useRouter();
  const { isDarkMode } = useUI();
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeContactMenu, setActiveContactMenu] = useState(null);

  // Get today's date in YYYY-MM-DD format for default filter
  const today = getTodayIST();

  const [filters, setFilters] = useState({
    loanNumber: "",
    customerName: "",
    mobileNumber: "",
    startDate: today,
    endDate: today,
  });

  // Pagination State
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalRecords, setTotalRecords] = useState(0);
  const [limit] = useState(25);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [isInitialized, setIsInitialized] = useState(false);
  const { showToast } = useToast();
  const user = getUserFromToken();

  // Load saved filters on mount
  useEffect(() => {
    const savedFilters = localStorage.getItem("dailyFollowupFilters");
    if (savedFilters) {
      try {
        const parsed = JSON.parse(savedFilters);
        setFilters((prev) => ({ ...prev, ...parsed }));
      } catch (e) {
        console.error("Failed to parse saved filters", e);
      }
    }
    setIsInitialized(true);
  }, []);

  // Save filters on change
  useEffect(() => {
    if (isInitialized) {
      localStorage.setItem("dailyFollowupFilters", JSON.stringify(filters));
    }
  }, [filters, isInitialized]);

  const fetchFollowups = async () => {
    try {
      setLoading(true);
      const params = {
        ...filters,
        pageNum: currentPage,
        limitNum: limit,
        followup: "true",
      };

      if (searchQuery.trim()) {
        params.loanNumber = searchQuery;
      }

      const res = await getDailyFollowupLoans(params);
      if (res.data) {
        setData(res.data.payments || []);
        setTotalPages(res.data.pagination.totalPages);
        setTotalRecords(res.data.pagination.total);
      }
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  };


  useEffect(() => {
    const timer = setTimeout(() => {
      fetchFollowups();
    }, 500);
    return () => clearTimeout(timer);
  }, [searchQuery, currentPage, filters]);

  const handlePageChange = (page) => {
    setCurrentPage(page);
  };

  const handleFilterChange = (e) => {
    const { name, value } = e.target;
    setFilters((prev) => ({ ...prev, [name]: value }));
  };

  const resetFilters = () => {
    setFilters({
      loanNumber: "",
      customerName: "",
      mobileNumber: "",
      startDate: today,
      endDate: today,
    });
    localStorage.removeItem("dailyFollowupFilters");
    setSearchQuery("");
    setCurrentPage(1);
  };
  return (
    <div className={`max-w-7xl mx-auto ${isDarkMode ? "daily-followup-dark-mode" : ""}`}>
      <style jsx global>{`
        /* Scoped daily loan followups dark mode overrides. Single style
           tag, kept unconditional so it covers both the table and any
           conditionally-rendered popup content. Prefixed with
           .daily-followup-dark-mode so nothing here can affect any other
           page. */
        .daily-followup-dark-mode .bg-white {
          background-color: #1e293b !important;
        }
        .daily-followup-dark-mode .bg-slate-50\/50 {
          background-color: rgba(51, 65, 85, 0.5) !important;
        }
        .daily-followup-dark-mode .bg-slate-50,
        .daily-followup-dark-mode .bg-slate-100 {
          background-color: #334155 !important;
        }
        .daily-followup-dark-mode .hover\:bg-slate-50:hover,
        .daily-followup-dark-mode .group:hover .group-hover\:bg-slate-50 {
          background-color: #334155 !important;
        }
        .daily-followup-dark-mode .bg-blue-50 {
          background-color: rgba(59, 130, 246, 0.15) !important;
        }
        .daily-followup-dark-mode .bg-blue-100 {
          background-color: rgba(59, 130, 246, 0.2) !important;
        }
        .daily-followup-dark-mode .bg-green-100 {
          background-color: rgba(34, 197, 94, 0.15) !important;
        }
        .daily-followup-dark-mode .bg-orange-50 {
          background-color: rgba(249, 115, 22, 0.15) !important;
        }
        .daily-followup-dark-mode .bg-red-100 {
          background-color: rgba(239, 68, 68, 0.2) !important;
        }
        .daily-followup-dark-mode .text-slate-900 {
          color: #f1f5f9 !important;
        }
        .daily-followup-dark-mode .text-slate-700 {
          color: #e2e8f0 !important;
        }
        .daily-followup-dark-mode .text-slate-600 {
          color: #cbd5e1 !important;
        }
        .daily-followup-dark-mode .text-slate-400,
        .daily-followup-dark-mode .text-slate-300 {
          color: #94a3b8 !important;
        }
        .daily-followup-dark-mode .border-slate-100,
        .daily-followup-dark-mode .border-slate-200,
        .daily-followup-dark-mode .border-blue-100,
        .daily-followup-dark-mode .border-green-200,
        .daily-followup-dark-mode .border-orange-100,
        .daily-followup-dark-mode .border-red-200 {
          border-color: rgba(255, 255, 255, 0.08) !important;
        }
        .daily-followup-dark-mode input,
        .daily-followup-dark-mode select,
        .daily-followup-dark-mode textarea {
          color-scheme: dark;
        }
      `}</style>
      <div className="flex justify-between items-start mb-8">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight uppercase">
            Daily Follow-ups
          </h1>
          <p className="text-slate-400 font-bold text-[9px] sm:text-sm uppercase tracking-[0.15em] mt-1.5">
            {totalRecords} RECORDS NEED ATTENTION
          </p>
        </div>
      </div>

      <div className="flex items-center gap-3 mb-8">
        <div className="flex-1 bg-white rounded-xl border border-slate-200 shadow-sm flex items-center h-[46px]">
          <div className="flex-1 flex items-center px-4">
            <div className="text-slate-300 text-lg">🔍</div>
            <input
              type="text"
              placeholder="SEARCH BY LOAN NUMBER..."
              className="w-full px-3 py-2 text-sm font-bold text-slate-700 focus:outline-none placeholder:text-slate-300 placeholder:font-black uppercase bg-transparent"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>
        <button
          onClick={() => setIsFilterOpen(true)}
          className="flex-none w-[46px] h-[46px] bg-white border border-slate-200 text-slate-400 rounded-xl flex items-center justify-center hover:bg-slate-50 transition-all shadow-sm"
          title="Change Date / Filters"
        >
          <svg
            className="w-5 h-5"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2.5"
              d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"
            />
          </svg>
        </button>
        <button
          onClick={resetFilters}
          className="flex-none px-6 h-[46px] bg-blue-50 border border-blue-100 text-primary rounded-xl font-black text-[10px] uppercase tracking-widest hover:bg-blue-100 transition-all flex items-center justify-center gap-2 shadow-sm"
        >
          Reset To Today
        </button>
      </div>

      <div className="bg-white rounded-3xl border border-slate-200 shadow-xl shadow-slate-100/50 overflow-hidden">
        <div className="overflow-x-auto scrollbar-thin scrollbar-thumb-slate-100 pb-1">
          <table className="w-full text-left border-collapse min-w-[1000px]">
            <thead>
              <tr className="bg-slate-50/50 border-b border-slate-200">
                <th className="px-6 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest whitespace-nowrap">
                  Loan ID
                </th>
                <th className="px-6 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest whitespace-nowrap">
                  Customer Name
                </th>
                <th className="px-6 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest whitespace-nowrap">
                  Mobile Number
                </th>
                <th className="px-6 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest text-center whitespace-nowrap">
                  Follow-up Date
                </th>
                <th className="px-6 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest text-center whitespace-nowrap">
                  Last Response
                </th>
                <th className="px-6 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest text-center whitespace-nowrap">
                  Status
                </th>
                <th className="px-6 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest text-center whitespace-nowrap sticky right-0 bg-slate-50 z-20 shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.05)]">
                  Action
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td
                    colSpan="7"
                    className="px-6 py-12 text-center text-slate-400 font-bold text-xs uppercase"
                  >
                    Loading records...
                  </td>
                </tr>
              ) : data.length === 0 ? (
                <tr>
                  <td
                    colSpan="7"
                    className="px-6 py-12 text-center text-slate-400 font-bold text-xs uppercase"
                  >
                  No follow-ups found for this date
                  </td>
                </tr>
              ) : (
                data.map((loan) => (
                  <tr
                    key={loan._id}
                    className="hover:bg-slate-50 transition-colors group"
                  >
                    <td className="px-6 py-5 whitespace-nowrap">
                      <Link prefetch={false}
                        href={`/admin/daily-loans/edit/${loan.loanId}`}
                        className="text-[11px] font-black text-primary uppercase tracking-wider hover:underline"
                      >
                        {loan.loanNumber}
                      </Link>
                    </td>
                    <td className="px-6 py-5 whitespace-nowrap font-black text-slate-900 text-xs uppercase tracking-tight">
                      {loan.customerName}
                    </td>
                    <td className="px-6 py-5 whitespace-nowrap">
                      <div className="flex flex-col gap-0.5">
                        {(loan.mobileNumbers || [loan.mobileNumber]).map((num, idx) => (
                          <button
                            key={idx}
                            onClick={(e) => {
                              const rect = e.currentTarget.getBoundingClientRect();
                              setActiveContactMenu({
                                number: num,
                                name: loan.customerName,
                                type: "Applicant",
                                x: rect.left,
                                y: rect.bottom,
                              });
                            }}
                            className="text-[11px] font-bold text-primary hover:underline transition-colors text-left"
                          >
                            {num}
                          </button>
                        ))}
                      </div>
                    </td>
                    <td className="px-6 py-5 text-center whitespace-nowrap">
                      <span className="text-[11px] font-black text-orange-600 bg-orange-50 px-3 py-1.5 rounded-lg border border-orange-100">
                        {loan.nextFollowUpDate
                          ? format(
                              new Date(loan.nextFollowUpDate),
                              "dd MMM yyyy",
                            )
                          : "—"}
                      </span>
                    </td>
                    <td className="px-6 py-5 text-center">
                      <div className="flex items-center justify-center max-w-[200px] mx-auto">
                        <span
                          className="text-[11px] font-bold text-slate-600 bg-slate-50 px-3 py-1.5 rounded-lg border border-slate-100 truncate w-full"
                          title={loan.clientResponse}
                        >
                          {loan.clientResponse || "No record"}
                        </span>
                      </div>
                    </td>
                    <td className="px-6 py-5 text-center whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-tighter border ${
                          loan.status === "Active"
                            ? "bg-green-100 text-green-700 border-green-200"
                            : loan.status === "Closed"
                              ? "bg-slate-100 text-slate-600 border-slate-200"
                              : "bg-red-100 text-red-700 border-red-200"
                        }`}
                      >
                        {loan.status}
                      </span>
                    </td>
                    <td className="px-6 py-5 text-center whitespace-nowrap sticky right-0 bg-white group-hover:bg-slate-50 z-10 transition-colors shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.05)]">
                      <TableActionMenu
                        actions={[
                          {
                            label: "Edit Loan",
                            onClick: () =>
                              router.push(
                                `/admin/daily-loans/edit/${loan.loanId}`,
                              ),
                          },
                          {
                            label: "Seize Vehicle",
                            onClick: () => {
                                 router.push(`/admin/daily-loans/edit/${loan.loanId}?action=seize`);
                            }
                          },
                        ]}
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Pagination
        currentPage={currentPage}
        totalPages={totalPages}
        onPageChange={handlePageChange}
        totalRecords={totalRecords}
        limit={limit}
      />

      {/* Filter Drawer */}
      {isFilterOpen && (
        <div className="fixed inset-0 z-[100] flex justify-end">
          <div
            className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm animate-fade-in"
            onClick={() => setIsFilterOpen(false)}
          ></div>
          <div className="relative w-full max-w-md bg-white h-full shadow-2xl animate-slide-in-right border-l border-slate-100 flex flex-col">
            <div className="p-8 border-b border-slate-100 flex items-center justify-between bg-white sticky top-0 z-10">
              <div>
                <h2 className="text-2xl font-black text-slate-900 uppercase tracking-tight">
                  Filters
                </h2>
              </div>
              <button
                onClick={() => setIsFilterOpen(false)}
                className="w-12 h-12 flex items-center justify-center rounded-2xl bg-slate-50 text-slate-400 hover:text-slate-600 border border-slate-100"
              >
                ✕
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-8">
              <div className="space-y-6">
                <div>
                  <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2.5">
                    Loan Number
                  </label>
                  <input
                    type="text"
                    name="loanNumber"
                    value={filters.loanNumber}
                    onChange={handleFilterChange}
                    className="w-full px-5 py-4 bg-slate-50 border border-slate-100 rounded-2xl text-sm font-bold text-slate-700 focus:outline-none focus:border-primary uppercase"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2.5">
                    Applicant Name
                  </label>
                  <input
                    type="text"
                    name="customerName"
                    value={filters.customerName}
                    onChange={handleFilterChange}
                    className="w-full px-5 py-4 bg-slate-50 border border-slate-100 rounded-2xl text-sm font-bold text-slate-700 focus:outline-none focus:border-primary uppercase"
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2.5">
                      From Date
                    </label>
                    <input
                      type="date"
                      name="startDate"
                      value={filters.startDate}
                      onChange={handleFilterChange}
                      className="w-full px-5 py-4 bg-slate-50 border border-slate-100 rounded-2xl text-sm font-bold text-slate-700 focus:outline-none focus:border-primary"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2.5">
                      To Date
                    </label>
                    <input
                      type="date"
                      name="endDate"
                      value={filters.endDate}
                      onChange={handleFilterChange}
                      className="w-full px-5 py-4 bg-slate-50 border border-slate-100 rounded-2xl text-sm font-bold text-slate-700 focus:outline-none focus:border-primary"
                    />
                  </div>
                </div>
              </div>
            </div>
            <div className="p-8 border-t border-slate-100 bg-slate-50/50 flex flex-col gap-3">
              <button
                onClick={() => setIsFilterOpen(false)}
                className="w-full bg-primary text-white py-4 rounded-2xl font-black text-[12px] uppercase tracking-widest shadow-xl shadow-blue-200 hover:bg-blue-700 transition-all flex items-center justify-center gap-2"
              >
                🔍 APPLY FILTERS
              </button>
              <button
                type="button"
                onClick={resetFilters}
                className="w-full bg-white border border-slate-200 text-slate-400 py-4 rounded-2xl font-black text-[12px] uppercase tracking-widest hover:text-slate-600 hover:bg-slate-50 transition-all"
              >
                RESET FILTERS
              </button>
            </div>
          </div>
        </div>
      )}

      <ContactActionMenu
        contact={activeContactMenu}
        onClose={() => setActiveContactMenu(null)}
      />

    </div>
  );
};

export default DailyFollowupList;
