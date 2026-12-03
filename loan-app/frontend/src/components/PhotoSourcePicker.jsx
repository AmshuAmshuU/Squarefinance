"use client";
import React, { useRef } from "react";
import { createPortal } from "react-dom";
import { Camera, Image as ImageIcon } from "lucide-react";
import { useUI } from "../context/UIContext";

// Asks "Take photo" or "Choose from gallery" and opens exactly that on the phone. Needed because one plain
// "any picture" button shows the camera on iPhones but, on many Android phones, only the gallery.
// The two hidden pickers stay mounted all the time (so the chosen picture is never lost when the sheet closes).
//   open    : show the two choices
//   onClose : close the choices
//   onFile  : (File) => void   called with the picture taken or chosen
const PhotoSourcePicker = ({ open, onClose, onFile, title = "Add picture" }) => {
  const { isDarkMode } = useUI();
  const camRef = useRef(null);
  const galRef = useRef(null);

  const pick = (ref) => {
    if (ref.current) {
      ref.current.value = "";
      ref.current.click(); // must happen inside this tap
    }
    onClose?.();
  };
  const handle = (e) => {
    const file = e.target.files?.[0];
    if (file) onFile?.(file);
  };

  const card = isDarkMode ? "bg-slate-800 border-white/10 text-slate-100" : "bg-white border-slate-200 text-slate-900";
  const quiet = isDarkMode ? "bg-slate-700 text-slate-200" : "bg-slate-100 text-slate-700";

  return (
    <>
      <input ref={camRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={handle} />
      <input ref={galRef} type="file" accept="image/*" className="hidden" onChange={handle} />
      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="fixed inset-0 z-[130] flex items-end sm:items-center justify-center p-3 bg-slate-900/70" onClick={onClose}>
            <div className={`w-full max-w-sm rounded-3xl border p-4 ${card}`} onClick={(e) => e.stopPropagation()}>
              <p className="text-sm font-black mb-3">{title}</p>
              <div className="flex flex-col gap-2">
                <button type="button" onClick={() => pick(camRef)} className="flex items-center gap-3 w-full py-3.5 px-4 rounded-xl bg-primary text-white font-black text-[12px] uppercase tracking-widest">
                  <Camera size={18} /> Take photo
                </button>
                <button type="button" onClick={() => pick(galRef)} className={`flex items-center gap-3 w-full py-3.5 px-4 rounded-xl font-black text-[12px] uppercase tracking-widest ${quiet}`}>
                  <ImageIcon size={18} /> Choose from gallery
                </button>
                <button type="button" onClick={onClose} className="w-full py-3 rounded-xl font-black text-[11px] uppercase tracking-widest text-slate-500">
                  Cancel
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};

export default PhotoSourcePicker;
