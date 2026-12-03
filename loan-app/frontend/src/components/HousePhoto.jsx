"use client";
import React, { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Camera, Home } from "lucide-react";
import { useToast } from "../context/ToastContext";
import { useUI } from "../context/UIContext";
import { getHousePhoto, setHousePhoto, deleteHousePhoto, uploadTempHousePhoto } from "../services/vehicleDocuments.service";
import { compressDocument } from "../utils/docCompress";
import PhotoSourcePicker from "./PhotoSourcePicker";

const fmt = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "");

// The small house photo tile inside the House location card (vehicle loans).
//   - While the loan is being created (no loanId): the picture is uploaded as a temp file and the form
//     keeps { token, thumbUrl } (`temp` / `onTempChange`); it is attached when the loan is saved. No approval.
//   - On an existing loan: Super Admin's add/change/delete apply at once; everyone else's go to Super
//     Admin for approval (a "Pending" badge shows meanwhile).
//   - readOnly (loan details page): the picture can only be looked at.
const HousePhoto = ({ loanId, temp, onTempChange, readOnly = false }) => {
  const { showToast } = useToast();
  const { isDarkMode } = useUI();
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const creating = !loanId;

  const load = useCallback(async () => {
    if (!loanId) return;
    try {
      const res = await getHousePhoto(loanId);
      setInfo(res.data);
    } catch {
      setInfo(null);
    }
  }, [loanId]);
  useEffect(() => { load(); }, [load]);

  const thumb = creating ? temp?.thumbUrl : info?.thumbUrl;
  const full = creating ? temp?.thumbUrl : info?.fullUrl;
  const has = creating ? !!temp?.token : !!info?.hasPhoto;
  const pending = !creating && info?.pending;
  const canChange = !readOnly && (creating || info?.canChange);

  const choose = () => setSheetOpen(true); // "Take photo" or "Choose from gallery"

  const onFile = async (file) => {
    if (!file) return;
    setBusy(true);
    try {
      const blob = await compressDocument(file);
      if (creating) {
        const res = await uploadTempHousePhoto(blob);
        onTempChange?.({ token: res.data.token, thumbUrl: res.data.thumbUrl });
        showToast("House photo added", "success");
      } else {
        const res = await setHousePhoto(loanId, blob);
        showToast(res?.data?.applied ? "House photo saved" : res?.message || "Sent to Super Admin for approval", res?.data?.applied ? "success" : "info");
        await load();
      }
      setOpen(false);
    } catch (err) {
      showToast(err.message || "Could not upload the photo", "error");
    } finally {
      setBusy(false);
    }
  };

  const doDelete = async () => {
    setBusy(true);
    try {
      if (creating) {
        onTempChange?.(null);
      } else {
        const res = await deleteHousePhoto(loanId);
        showToast(res?.data?.applied ? "House photo deleted" : res?.message || "Delete request sent to Super Admin for approval", res?.data?.applied ? "success" : "info");
        await load();
      }
      setOpen(false);
      setConfirmDelete(false);
    } catch (err) {
      showToast(err.message || "Could not delete the photo", "error");
    } finally {
      setBusy(false);
    }
  };

  const onTile = () => {
    if (has) { setOpen(true); setConfirmDelete(false); return; }
    if (pending) { showToast("A house photo request is waiting for approval", "info"); return; }
    if (canChange) choose();
    else showToast("No house photo added", "info");
  };

  const tile = isDarkMode
    ? { bg: has ? "#0f172a" : "#334155", border: "rgba(255,255,255,0.14)", text: "#cbd5e1" }
    : { bg: has ? "#e2e8f0" : "#f1f5f9", border: "#cbd5e1", text: "#64748b" };
  const card = isDarkMode ? "bg-slate-800 border-white/10 text-slate-100" : "bg-white border-slate-200 text-slate-900";
  const sub = isDarkMode ? "text-slate-400" : "text-slate-500";
  const quiet = isDarkMode ? "bg-slate-700 text-slate-200" : "bg-slate-100 text-slate-600";

  return (
    <>
      <button
        type="button"
        onClick={onTile}
        disabled={busy}
        aria-label="House photo"
        style={{ position: "relative", width: 68, height: 52, borderRadius: 8, border: `1px solid ${tile.border}`, background: tile.bg, color: tile.text, overflow: "hidden", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 1, padding: 0, cursor: has || canChange ? "pointer" : "default", flexShrink: 0 }}
      >
        {has && thumb ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={thumb} alt="House" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        ) : canChange && !pending ? (
          <>
            <Camera size={18} />
            <span style={{ fontSize: 9, fontWeight: 800 }}>House photo</span>
          </>
        ) : (
          <>
            <Home size={18} />
            <span style={{ fontSize: 9, fontWeight: 800 }}>{pending ? "Pending" : "No photo"}</span>
          </>
        )}
        {pending && has && (
          <span style={{ position: "absolute", left: 0, right: 0, bottom: 0, fontSize: 8, fontWeight: 900, textAlign: "center", background: "#fbbf24", color: "#451a03" }}>PENDING</span>
        )}
        {busy && <span style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.5)", color: "#fff", fontSize: 9, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center" }}>Wait…</span>}
      </button>

      <PhotoSourcePicker open={sheetOpen} onClose={() => setSheetOpen(false)} onFile={onFile} title="House photo" />

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="fixed inset-0 z-[110] flex items-center justify-center p-3 bg-slate-900/80" onClick={() => !busy && setOpen(false)}>
            <div className={`w-full max-w-md rounded-3xl border p-4 ${card}`} onClick={(e) => e.stopPropagation()}>
              <div className="text-sm font-black mb-2">House photo</div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={full} alt="House" className="w-full max-h-[62vh] object-contain rounded-xl bg-black/5" />
              {!creating && info?.uploadedAt && <p className={`text-xs font-semibold mt-2 ${sub}`}>Added on {fmt(info.uploadedAt)}</p>}
              {pending && (
                <p className="mt-2 text-xs font-bold text-amber-600">
                  {pending.requestedByName ? `${pending.requestedByName} asked to ` : "A request to "}
                  {pending.action === "delete" ? "delete" : "change"} this - waiting for Super Admin approval.
                </p>
              )}
              {confirmDelete ? (
                <div className="mt-3">
                  <p className="text-sm font-black mb-2">Delete the house photo?</p>
                  <div className="flex gap-3">
                    <button type="button" onClick={doDelete} disabled={busy} className="flex-1 py-3 rounded-xl bg-red-500 text-white font-black text-[10px] uppercase tracking-widest disabled:opacity-50">
                      {busy ? "Please wait…" : creating || info?.isSuperAdmin ? "Yes, delete" : "Yes, ask to delete"}
                    </button>
                    <button type="button" onClick={() => setConfirmDelete(false)} className={`flex-1 py-3 rounded-xl font-black text-[10px] uppercase tracking-widest ${quiet}`}>No</button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 flex gap-3">
                  {canChange && !pending && (
                    <>
                      <button type="button" onClick={choose} className="flex-1 py-3 rounded-xl bg-primary text-white font-black text-[10px] uppercase tracking-widest">Change</button>
                      <button type="button" onClick={() => setConfirmDelete(true)} className={`flex-1 py-3 rounded-xl font-black text-[10px] uppercase tracking-widest ${isDarkMode ? "bg-red-500/15 text-red-300" : "bg-red-50 text-red-600"}`}>Delete</button>
                    </>
                  )}
                  <button type="button" onClick={() => setOpen(false)} className={`flex-1 py-3 rounded-xl font-black text-[10px] uppercase tracking-widest ${quiet}`}>Close</button>
                </div>
              )}
              {canChange && !creating && !info?.isSuperAdmin && !pending && (
                <p className={`text-[11px] mt-2 ${sub}`}>Changes go to Super Admin for approval.</p>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};

export default HousePhoto;
