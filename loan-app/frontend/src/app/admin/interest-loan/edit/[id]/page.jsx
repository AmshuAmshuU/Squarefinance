"use client";
import React, { useState, useEffect, useRef } from "react";
import { useRouter, useParams, useSearchParams } from "next/navigation";
import AuthGuard from "@/components/AuthGuard";
import Sidebar from "@/components/Sidebar";
import Navbar from "@/components/Navbar";
import InterestLoanForm from "@/components/InterestLoanForm";
import LoanROICard from "@/components/LoanROICard";
import CustomerLocationPanel from "@/components/CustomerLocationPanel";
import CustomerAppLink from "@/components/CustomerAppLink";
import interestLoanService from "@/services/interestLoanService";
import { useToast } from "@/context/ToastContext";
import { useUI } from "@/context/UIContext";
import { useLoanPrevNext } from "@/components/LoanPrevNext";
import LoanTopBar from "@/components/LoanTopBar";

const EditInterestLoanPage = () => {
  const router = useRouter();
  const searchParams = useSearchParams();
  const returnTo = searchParams.get("returnTo") || "/admin/interest-loan";
  const { id } = useParams();
  const { showToast } = useToast();
  const { isDarkMode } = useUI();
  const [loan, setLoan] = useState(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [emis, setEmis] = useState([]);
  const formStateRef = useRef(null);
  const saveOkRef = useRef(false);
  const { hasPrev, hasNext, goPrev, goNext, goBack, modal: prevNextModal } = useLoanPrevNext({
    loanModel: "InterestLoan",
    id,
    mode: "edit",
    formStateRef,
    saveSucceededRef: saveOkRef,
  });

  const fetchLoan = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await interestLoanService.getLoanById(id);
      setLoan(res.data.loan);
      setEmis(res.data.emis || []);
    } catch (err) {
      if (!silent) showToast(err.message || "Failed to fetch loan", "error");
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    if (id) fetchLoan();
  }, [id]);

  // Smart Polling: Refresh data automatically if any EMI is waiting for approval
  useEffect(() => {
    let interval;
    const hasWaitingApprovals = emis.some(emi => emi.status === "Waiting for Approval");
    
    if (hasWaitingApprovals) {
      interval = setInterval(() => {
        fetchLoan(true); // Silent refresh
      }, 10000); // Check every 10 seconds
    }
    
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [emis, id]);

  const handleSubmit = async (values) => {
    setSubmitting(true);
    try {
      const res = await interestLoanService.updateLoan(id, values);
      saveOkRef.current = true;
      const msg = res?.message || "";
      if (msg.toLowerCase().includes("approval")) {
        showToast("Changes submitted for approval by Super Admin", "info");
      } else {
        showToast("Interest loan updated successfully", "success");
      }
      await fetchLoan();
    } catch (err) {
      showToast(err.message || "Failed to update", "error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthGuard>
      <style jsx global>{`
        /* Scoped interest loan edit page dark mode overrides. Prefixed
           with .interest-loan-edit-dark-mode so nothing here can affect
           any other page. InterestLoanForm styles itself. */
        .interest-loan-edit-dark-mode {
          background-color: #0f172a;
        }
        .interest-loan-edit-dark-mode .bg-\[\#F8FAFC\]\/80 {
          background-color: rgba(15, 23, 42, 0.8) !important;
        }
        .interest-loan-edit-dark-mode .bg-blue-50 {
          background-color: rgba(59, 130, 246, 0.15) !important;
        }
        .interest-loan-edit-dark-mode .border-slate-100,
        .interest-loan-edit-dark-mode .border-blue-100 {
          border-color: rgba(255, 255, 255, 0.08) !important;
        }
        .interest-loan-edit-dark-mode .bg-white {
          background-color: #1e293b !important;
        }
        .interest-loan-edit-dark-mode .bg-slate-50,
        .interest-loan-edit-dark-mode .bg-slate-50\/50,
        .interest-loan-edit-dark-mode .bg-slate-50\/80 {
          background-color: #334155 !important;
        }
        .interest-loan-edit-dark-mode .bg-emerald-50 {
          background-color: rgba(16, 185, 129, 0.15) !important;
        }
        .interest-loan-edit-dark-mode .bg-blue-50 {
          background-color: rgba(59, 130, 246, 0.15) !important;
        }
        .interest-loan-edit-dark-mode .bg-amber-50 {
          background-color: rgba(245, 158, 11, 0.15) !important;
        }
        .interest-loan-edit-dark-mode .hover\:bg-slate-50:hover,
        .interest-loan-edit-dark-mode .hover\:bg-slate-50\/50:hover {
          background-color: #334155 !important;
        }
        .interest-loan-edit-dark-mode .text-slate-900 {
          color: #f1f5f9 !important;
        }
        .interest-loan-edit-dark-mode .text-slate-600,
        .interest-loan-edit-dark-mode .text-slate-500,
        .interest-loan-edit-dark-mode .text-slate-400 {
          color: #94a3b8 !important;
        }
        .interest-loan-edit-dark-mode .border-slate-100,
        .interest-loan-edit-dark-mode .border-slate-200,
        .interest-loan-edit-dark-mode .border-emerald-100 {
          border-color: rgba(255, 255, 255, 0.08) !important;
        }
      `}</style>
      <div className={`flex min-h-screen bg-[#F8FAFC] transition-colors duration-300 ${isDarkMode ? "interest-loan-edit-dark-mode" : ""}`}>
        <Sidebar />
        <div className="flex-1 flex flex-col min-w-0">
          <Navbar />
          <main className="flex-1 p-4 sm:p-8">
            <div className="max-w-5xl mx-auto">
              <LoanTopBar
                title="Modify"
                loanModel="InterestLoan"
                loanId={id}
                loanNumber={loan?.loanNumber}
                customerName={loan?.customerName}
                status={loan?.status}
                hasPrev={hasPrev}
                hasNext={hasNext}
                goPrev={goPrev}
                goNext={goNext}
                onBack={() => goBack(returnTo)}
              />

              {loading ? (
                <div className="text-center py-12 text-slate-400 font-bold">Loading...</div>
              ) : (
                <>
                  <InterestLoanForm
                    initialData={loan}
                    onSubmit={handleSubmit}
                    formStateRef={formStateRef}
                    submitting={submitting}
                    emis={emis}
                    onRefresh={fetchLoan}
                    onCancel={() => goBack(returnTo)}
                  />

                  <div className="mt-6">
                    <CustomerLocationPanel
                      lat={loan?.lastLocationLat}
                      lng={loan?.lastLocationLng}
                      lastLocationAt={loan?.lastLocationAt}
                      loanModel="InterestLoan"
                      loanId={id}
                    />
                  </div>

                  <LoanROICard fetchFn={interestLoanService.getLoanROI} loanId={id} />
                  <CustomerAppLink loanModel="InterestLoan" loanId={id} />
                </>
              )}
            </div>
          </main>
        </div>
      </div>
      {prevNextModal}
    </AuthGuard>
  );
};

export default EditInterestLoanPage;
