"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useToast } from "../context/ToastContext";
import { useUI } from "../context/UIContext";
import { getDocuments, setDocument, deleteDocument } from "../services/vehicleDocuments.service";
import { compressDocument } from "../utils/docCompress";
import PhotoSourcePicker from "./PhotoSourcePicker";

const fmt = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "");

// "Vehicle documents" card on every vehicle loan page, between the ROI card and the customer link:
// five slots (RC Front, RC Back, Permit, FC, Insurance), one picture each. Super Admin's changes
// apply at once; everyone else's go to Super Admin for approval (adding, changing and deleting).
const LoanDocuments = ({ loanId }) => {
  const { showToast } = useToast();
  const { isDarkMode } = useUI();
  const [info, setInfo] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busyKey, setBusyKey] = useState(null);
  const [viewKey, setViewKey] = useState(null);
  const [zoom, setZoom] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const pickKeyRef = useRef(null);

  const load = useCallback(async () => {
    if (!loanId) return;
    try {
      const res = await getDocuments(loanId);
      setInfo(res.data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [loanId]);

  useEffect(() => { load(); }, [load]);

  const afterChange = async (res, doneMsg) => {
    const applied = res?.data?.applied;
    showToast(applied ? doneMsg : res?.message || "Sent to Super Admin for approval", applied ? "success" : "info");
    await load();
  };

  const choose = (key) => {
    pickKeyRef.current = key;
    setSheetOpen(true); // "Take photo" or "Choose from gallery"
  };

  const onFile = async (file) => {
    const key = pickKeyRef.current;
    if (!file || !key) return;
    setBusyKey(key);
    try {
      const blob = await compressDocument(file);
      const res = await setDocument(loanId, key, blob);
      await afterChange(res, "Picture saved");
      setViewKey(null);
    } catch (err) {
      showToast(err.message || "Could not upload the picture", "error");
    } finally {
      setBusyKey(null);
    }
  };

  const doDelete = async () => {
    const key = viewKey;
    setBusyKey(key);
    try {
      const res = await deleteDocument(loanId, key);
      await afterChange(res, "Picture deleted");
      setViewKey(null);
      setConfirmDelete(false);
    } catch (err) {
      showToast(err.message || "Could not delete the picture", "error");
    } finally {
      setBusyKey(null);
    }
  };

  const onTile = (d) => {
    if (d.hasDoc) { setViewKey(d.key); setZoom(false); setConfirmDelete(false); return; }
    if (d.pending) { showToast("A request for this document is waiting for approval", "info"); return; }
    if (info?.canChange) choose(d.key);
    else showToast("You do not have permission to add documents", "info");
  };

  const c = isDarkMode
    ? { card: "bg-slate-800 border-white/10 text-slate-100", sub: "text-slate-400", tile: "bg-slate-700 border-white/10 text-slate-300", quiet: "bg-slate-700 text-slate-200 hover:bg-slate-600" }
    : { card: "bg-white border-slate-200 text-slate-900", sub: "text-slate-500", tile: "bg-slate-100 border-slate-200 text-slate-500", quiet: "bg-slate-100 text-slate-600 hover:bg-slate-200" };

  const view = info?.docs?.find((d) => d.key === viewKey) || null;

  return (
    <div className={`mt-6 rounded-2xl border p-4 ${c.card}`}>
      <div className={`text-[10px] font-black uppercase tracking-[0.12em] mb-3 ${c.sub}`}>Vehicle documents</div>
      {failed && !info ? (
        <p className={`text-xs ${c.sub}`}>Documents are not available right now.</p>
      ) : !info ? (
        <p className={`text-xs ${c.sub}`}>Loading…</p>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          {info.docs.map((d) => (
            <button
              key={d.key}
              type="button"
              onClick={() => onTile(d)}
              disabled={busyKey === d.key}
              className={`relative rounded-xl border overflow-hidden text-left ${c.tile} ${d.key === "insurance" ? "col-span-1" : ""}`}
              style={{ aspectRatio: "7 / 5" }}
            >
              {d.hasDoc ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={d.thumbUrl} alt={d.label} className="w-full h-full object-cover" loading="lazy" />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center gap-1">
                  <span className="text-2xl font-black leading-none">+</span>
                  <span className="text-[10px] font-bold">Add</span>
                </div>
              )}
              <span className="absolute left-0 right-0 bottom-0 px-2 py-1 text-[10px] font-black uppercase tracking-wider bg-black/55 text-white">{d.label}</span>
              {d.pending && (
                <span className="absolute top-1 right-1 px-1.5 py-0.5 rounded bg-amber-400 text-amber-950 text-[8px] font-black uppercase tracking-wider">Pending</span>
              )}
              {busyKey === d.key && (
                <span className="absolute inset-0 flex items-center justify-center bg-black/50 text-white text-[11px] font-bold">Uploading…</span>
              )}
            </button>
          ))}
        </div>
      )}

      <PhotoSourcePicker open={sheetOpen} onClose={() => setSheetOpen(false)} onFile={onFile} title={info?.docs?.find((d) => d.key === pickKeyRef.current)?.label || "Add picture"} />

      {view &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="fixed inset-0 z-[110] flex items-center justify-center p-3 bg-slate-900/80" onClick={() => !busyKey && setViewKey(null)}>
            <div className={`w-full max-w-md rounded-3xl border p-4 ${c.card}`} onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm font-black">{view.label}</span>
                <button type="button" onClick={() => setZoom((z) => !z)} className={`text-[11px] font-black px-3 py-1.5 rounded-lg ${c.quiet}`}>{zoom ? "Fit" : "Zoom"}</button>
              </div>
              <div className="rounded-xl overflow-auto bg-black/5" style={{ maxHeight: "62vh" }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={view.fullUrl} alt={view.label} style={{ width: zoom ? "240%" : "100%", maxWidth: "none", display: "block" }} />
              </div>
              <p className={`text-xs font-semibold mt-2 ${c.sub}`}>{view.uploadedAt ? `Added on ${fmt(view.uploadedAt)}` : "Added"}</p>
              {view.pending && (
                <p className="mt-2 text-xs font-bold text-amber-600">
                  {view.pending.requestedByName ? `${view.pending.requestedByName} asked to ` : "A request to "}
                  {view.pending.action === "delete" ? "delete" : "change"} this - waiting for Super Admin approval.
                </p>
              )}
              {confirmDelete ? (
                <div className="mt-3">
                  <p className="text-sm font-black mb-2">Delete {view.label}?</p>
                  <div className="flex gap-3">
                    <button type="button" onClick={doDelete} disabled={!!busyKey} className="flex-1 py-3 rounded-xl bg-red-500 text-white font-black text-[10px] uppercase tracking-widest disabled:opacity-50">
                      {busyKey ? "Please wait…" : info.isSuperAdmin ? "Yes, delete" : "Yes, ask to delete"}
                    </button>
                    <button type="button" onClick={() => setConfirmDelete(false)} className={`flex-1 py-3 rounded-xl font-black text-[10px] uppercase tracking-widest ${c.quiet}`}>No</button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 flex gap-3">
                  {info.canChange && !view.pending && (
                    <>
                      <button type="button" onClick={() => choose(view.key)} className="flex-1 py-3 rounded-xl bg-primary text-white font-black text-[10px] uppercase tracking-widest">Change</button>
                      <button type="button" onClick={() => setConfirmDelete(true)} className={`flex-1 py-3 rounded-xl font-black text-[10px] uppercase tracking-widest ${isDarkMode ? "bg-red-500/15 text-red-300" : "bg-red-50 text-red-600"}`}>Delete</button>
                    </>
                  )}
                  <button type="button" onClick={() => setViewKey(null)} className={`flex-1 py-3 rounded-xl font-black text-[10px] uppercase tracking-widest ${c.quiet}`}>Close</button>
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};

export default LoanDocuments;
