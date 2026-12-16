"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import "leaflet/dist/leaflet.css";
import "leaflet.markercluster/dist/MarkerCluster.css";
import { useUI } from "../context/UIContext";
import { loanPathFor, whenIST } from "../context/LocationAlertContext";
import { getMapData, getMapTrail, getMapTrails, getMapHomes, requestUpdateAll } from "../services/phoneMonitor.service";

// "Full map": the last known spot of every customer-app phone whose loan is Active or For Seizing, on a free
// OpenStreetMap map (Leaflet). Pinch / mouse-wheel to zoom, drag to move. Pins are coloured by how old the
// position is; F = For Seizing, W = watched. Tapping a pin shows that customer's last 24 hours' trail and house.
// Loads when the screen opens and after "Update all now" - there is no automatic refresh.
// "Homes" shows ONLY customers' saved house locations (every Active / For Seizing loan, app or no app).
const OFFICE = [12.92836, 77.560394];
const COL = { g: "#639922", a: "#EF9F27", r: "#E24B4A", x: "#888780" };
const FILTERS = [["all", "All"], ["watch", "Watched"], ["fs", "For Seizing"], ["veh", "Vehicle"], ["homes", "Homes"]];
const OFFICE_SVG = '<svg width="28" height="36" viewBox="0 0 28 36"><rect x="12.5" y="0" width="1.5" height="5" fill="#26215C"/><rect x="8" y="4" width="12" height="4" rx="1" fill="#26215C" stroke="#FAC775" stroke-width="1"/><rect x="3" y="8" width="22" height="26" rx="1.5" fill="#26215C" stroke="#FAC775" stroke-width="1.5"/><text x="14" y="25" text-anchor="middle" font-family="Arial" font-weight="700" font-size="10" fill="#FAC775">SF</text><rect x="1" y="33.5" width="26" height="2" rx="1" fill="#26215C"/></svg>';
const HOME_SVG = '<div style="width:24px;height:24px;border-radius:50%;background:#E1F5EE;border:2px solid #0F6E56;display:flex;align-items:center;justify-content:center"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#0F6E56" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/></svg></div>';

const keyOf = (p) => `${p.loanModel}:${p.loanId}`;
const colourOf = (p, now) => {
  if (p.uninstalled) return "x";
  const min = (now - new Date(p.at).getTime()) / 60000;
  return min < 60 ? "g" : min < 24 * 60 ? "a" : "r";
};
const lettersOf = (p) => (p.status === "For Seizing" ? "F" : "") + (p.watched ? "W" : "");
const ago = (d, now) => {
  const m = Math.round((now - new Date(d).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} days ago`;
};
const timeIST = (d) => new Date(d).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true });
const pinHtml = (colour, letters, big) => {
  const s = big ? 32 : letters ? 28 : 24;
  const off = 15 - s / 2;
  const fs = letters.length > 1 ? 12 : 15;
  return `<div style="position:relative;width:30px;height:${Math.ceil(15 + s * 0.71) + 4}px"><div class="sf-pin" style="left:${off}px;top:${off}px;width:${s}px;height:${s}px;background:${colour}">${letters ? `<b class="sf-L" style="font-size:${fs}px">${letters}</b>` : ""}</div></div>`;
};
const pinAnchor = (letters, big) => [15, 15 + (big ? 32 : letters ? 28 : 24) * 0.7071];
// A customer's house (Homes button): green house circle, F / W letters at its corner.
const homeHtml = (letters, big) => {
  const s = big ? 32 : 26;
  const fs = letters.length > 1 ? 11 : 13;
  return `<div style="position:relative;width:${s}px;height:${s}px;border-radius:50%;background:#E1F5EE;border:2px solid #0F6E56;box-sizing:border-box;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 4px rgba(0,0,0,0.3)"><svg width="${big ? 17 : 14}" height="${big ? 17 : 14}" viewBox="0 0 24 24" fill="none" stroke="#0F6E56" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/></svg>${letters ? `<b class="sf-L" style="position:absolute;right:-8px;top:-9px;transform:none;font-size:${fs}px">${letters}</b>` : ""}</div>`;
};

const FullMap = () => {
  const { isDarkMode } = useUI();
  const c = isDarkMode
    ? { bg: "#0f172a", card: "#1e293b", border: "rgba(255,255,255,0.12)", text: "#f1f5f9", muted: "#94a3b8", link: "#93c5fd", hover: "#334155" }
    : { bg: "#f8fafc", card: "#ffffff", border: "#e2e8f0", text: "#0f172a", muted: "#64748b", link: "#1d4ed8", hover: "#eff6ff" };

  const [pins, setPins] = useState([]);
  const [homes, setHomes] = useState(null); // loaded the first time "Homes" is pressed
  const [loadedAt, setLoadedAt] = useState(null);
  const [err, setErr] = useState("");
  const [ua, setUa] = useState(null); // { nextAt, lastAt, lastBy, waitMinutes }
  const [uaMsg, setUaMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("all");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(null); // key of the tapped pin
  const [trail, setTrail] = useState(null);
  const [allTrails, setAllTrails] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [wide, setWide] = useState(true);
  const [mapReady, setMapReady] = useState(false);
  const [corner, setCorner] = useState("TL");

  const boxRef = useRef(null);
  const cardRef = useRef(null);
  const L = useRef(null);
  const map = useRef(null);
  const cluster = useRef(null);
  const selLayer = useRef(null);
  const allLayer = useRef(null);

  // Minute clock (for "x min ago" and the Update-all wait) + phone/tablet width.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    const onResize = () => setWide(window.innerWidth >= 768);
    onResize();
    window.addEventListener("resize", onResize);
    return () => { clearInterval(t); window.removeEventListener("resize", onResize); };
  }, []);

  const load = useCallback(async () => {
    try {
      const d = await getMapData();
      setPins(d.pins || []);
      setUa(d.updateAll || null);
      setLoadedAt(new Date());
      setErr("");
      return d;
    } catch (e) {
      setErr(e.message || "Could not load the map");
      return null;
    }
  }, []);

  // Create the map once (Leaflet only runs in the browser).
  useEffect(() => {
    let dead = false;
    (async () => {
      const mod = await import("leaflet");
      const Lf = mod.default || mod;
      window.L = Lf;
      await import("leaflet.markercluster");
      if (dead || !boxRef.current || map.current) return;
      L.current = Lf;
      const m = Lf.map(boxRef.current, { zoomControl: false, minZoom: 2, maxZoom: 19, worldCopyJump: true }).setView(OFFICE, 12);
      Lf.control.zoom({ position: "topright" }).addTo(m);
      Lf.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap contributors" }).addTo(m);
      Lf.marker(OFFICE, { icon: Lf.divIcon({ html: OFFICE_SVG, className: "", iconSize: [28, 36], iconAnchor: [14, 36] }), zIndexOffset: 1000, keyboard: false })
        .bindTooltip("Square Finance office", { direction: "top", offset: [0, -34] }).addTo(m);
      cluster.current = Lf.markerClusterGroup({
        maxClusterRadius: 45, showCoverageOnHover: false, disableClusteringAtZoom: 16, spiderfyOnMaxZoom: true,
        iconCreateFunction: (cl) => Lf.divIcon({ html: `<div class="sf-cl">${cl.getChildCount()}</div>`, className: "", iconSize: [38, 38] }),
      });
      m.addLayer(cluster.current);
      selLayer.current = Lf.layerGroup().addTo(m);
      allLayer.current = Lf.layerGroup().addTo(m);
      map.current = m;
      setMapReady(true);
      const d = await load();
      if (d?.pins?.length) {
        const b = Lf.latLngBounds(d.pins.map((p) => [p.lat, p.lng]));
        b.extend(OFFICE);
        m.fitBounds(b, { padding: [40, 40], maxZoom: 15 });
      }
    })();
    return () => {
      dead = true;
      if (map.current) { map.current.remove(); map.current = null; }
    };
  }, [load]);

  const isHome = filter === "homes";
  useEffect(() => {
    if (!isHome || homes) return;
    getMapHomes().then((d) => setHomes(d.homes || [])).catch((e) => { setErr(e.message || "Could not load the homes"); setHomes([]); });
  }, [isHome, homes]);
  const visible = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (isHome) return (homes || []).filter((p) => !t || `${p.loanNumber} ${p.customerName} ${p.vehicleNumber || ""}`.toLowerCase().includes(t));
    return pins.filter((p) => {
      if (t && !`${p.loanNumber} ${p.customerName} ${p.vehicleNumber || ""}`.toLowerCase().includes(t)) return false;
      if (filter === "watch") return p.watched;
      if (filter === "fs") return p.status === "For Seizing";
      if (filter === "veh") return p.loanModel === "Loan";
      return true;
    });
  }, [pins, homes, isHome, q, filter]);
  const selPin = useMemo(() => visible.find((p) => keyOf(p) === sel) || null, [visible, sel]);

  // When "Homes" is pressed (and the homes have arrived), zoom out to show all of them.
  useEffect(() => {
    const Lf = L.current;
    if (!isHome || !homes || !homes.length || !mapReady || !Lf || !map.current) return;
    const b = Lf.latLngBounds(homes.map((h) => [h.lat, h.lng]));
    b.extend(OFFICE);
    map.current.fitBounds(b, { padding: [40, 40], maxZoom: 15 });
  }, [isHome, homes, mapReady]);

  // Pins.
  useEffect(() => {
    const Lf = L.current;
    if (!mapReady || !Lf) return;
    cluster.current.clearLayers();
    const ms = visible.map((p) => {
      const lt = lettersOf(p);
      const big = keyOf(p) === sel;
      const mk = Lf.marker([p.lat, p.lng], {
        icon: isHome
          ? Lf.divIcon({ html: homeHtml(lt, big), className: "", iconSize: [big ? 32 : 26, big ? 32 : 26], iconAnchor: [big ? 16 : 13, big ? 16 : 13] })
          : Lf.divIcon({ html: pinHtml(COL[colourOf(p, now)], lt, big), className: "", iconSize: [30, 40], iconAnchor: pinAnchor(lt, big) }),
        zIndexOffset: big ? 900 : lt ? 200 : 0,
        title: `${p.loanNumber} ${p.customerName}`,
      });
      mk.on("click", () => setSel(keyOf(p)));
      return mk;
    });
    cluster.current.addLayers(ms);
  }, [visible, sel, now, mapReady, isHome]);

  // Selected loan: fetch its trail + house.
  useEffect(() => {
    setTrail(null);
    if (!selPin) return;
    if (isHome) { setTrail({ points: [], home: null }); return; }
    let dead = false;
    getMapTrail(selPin.loanModel, selPin.loanId).then((d) => { if (!dead) setTrail(d); }).catch(() => { if (!dead) setTrail({ points: [], home: null }); });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, selPin?.lat, selPin?.lng, isHome]);

  // Draw the trail + house and keep the pin, trail and house clear of the details card.
  useEffect(() => {
    const Lf = L.current;
    const m = map.current;
    if (!mapReady || !Lf || !m) return;
    selLayer.current.clearLayers();
    if (!selPin) return;
    const colour = COL[colourOf(selPin, now)];
    const pts = (trail?.points || []).map((p) => [p.lat, p.lng]);
    const here = [selPin.lat, selPin.lng];
    if (pts.length) {
      const line = [...pts];
      const last = line[line.length - 1];
      if (!last || last[0] !== here[0] || last[1] !== here[1]) line.push(here);
      Lf.polyline(line, { color: colour, weight: 3, opacity: 0.85, dashArray: "4 6", interactive: false }).addTo(selLayer.current);
      pts.forEach((p, i) => Lf.circleMarker(p, { radius: 4, stroke: false, fillColor: colour, fillOpacity: 0.2 + 0.65 * ((i + 1) / pts.length), interactive: false }).addTo(selLayer.current));
    }
    const home = trail?.home ? [trail.home.lat, trail.home.lng] : null;
    if (home) {
      Lf.polyline([home, here], { color: "#0F6E56", weight: 1.5, opacity: 0.7, dashArray: "1 6", interactive: false }).addTo(selLayer.current);
      Lf.marker(home, { icon: Lf.divIcon({ html: HOME_SVG, className: "", iconSize: [24, 24], iconAnchor: [12, 12] }), title: "Home", zIndexOffset: 800 }).addTo(selLayer.current);
    }
    if (!trail) return; // place once the trail is known
    const all = [here, ...pts, ...(home ? [home] : [])];
    const bounds = Lf.latLngBounds(all);
    const size = m.getSize();
    const card = cardRef.current;
    const cw = card ? card.offsetWidth : 290;
    const ch = card ? card.offsetHeight : 140;
    if (!wide) {
      m.fitBounds(bounds, { paddingTopLeft: [40, 50], paddingBottomRight: [40, ch + 30], maxZoom: 16 });
      return;
    }
    const px = all.map((ll) => m.latLngToContainerPoint(ll));
    const box = { l: Math.min(...px.map((p) => p.x)) - 20, r: Math.max(...px.map((p) => p.x)) + 20, t: Math.min(...px.map((p) => p.y)) - 44, b: Math.max(...px.map((p) => p.y)) + 16 };
    const rects = {
      TL: { l: 10, t: 10 }, TR: { l: size.x - cw - 56, t: 10 },
      BL: { l: 10, t: size.y - ch - 34 }, BR: { l: size.x - cw - 56, t: size.y - ch - 34 },
    };
    const inside = box.l > 0 && box.t > 0 && box.r < size.x && box.b < size.y;
    const hits = (k) => !(rects[k].l + cw < box.l || rects[k].l > box.r || rects[k].t + ch < box.t || rects[k].t > box.b);
    const mid = { x: (box.l + box.r) / 2, y: (box.t + box.b) / 2 };
    const order = Object.keys(rects).sort((a, b) =>
      Math.hypot(rects[b].l + cw / 2 - mid.x, rects[b].t + ch / 2 - mid.y) - Math.hypot(rects[a].l + cw / 2 - mid.x, rects[a].t + ch / 2 - mid.y));
    const free = inside ? order.find((k) => !hits(k)) : null;
    if (free) { setCorner(free); return; }
    const k = order[0];
    setCorner(k);
    const roomSide = size.x - cw - 90 > 160;
    const pad = roomSide
      ? (k[1] === "L" ? { paddingTopLeft: [cw + 30, 50], paddingBottomRight: [30, 30] } : { paddingTopLeft: [30, 50], paddingBottomRight: [cw + 70, 30] })
      : (k[0] === "T" ? { paddingTopLeft: [30, ch + 60], paddingBottomRight: [30, 30] } : { paddingTopLeft: [30, 50], paddingBottomRight: [30, ch + 40] });
    m.fitBounds(bounds, { ...pad, maxZoom: Math.max(m.getZoom(), 13) > 16 ? 16 : Math.max(m.getZoom(), 13) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trail, selPin?.lat, selPin?.lng, mapReady, wide]);

  // Faint trails of every phone (only while "Trails: all" is on).
  useEffect(() => {
    const Lf = L.current;
    if (!mapReady || !Lf) return;
    allLayer.current.clearLayers();
    if (!allTrails || isHome) return;
    let dead = false;
    getMapTrails().then((d) => {
      if (dead) return;
      const show = new Set(visible.map(keyOf));
      Object.entries(d.trails || {}).forEach(([k, pts]) => {
        const p = visible.find((v) => keyOf(v) === k);
        if (!show.has(k) || pts.length < 2 || !p) return;
        Lf.polyline(pts, { color: COL[colourOf(p, Date.now())], weight: 2, opacity: 0.3, dashArray: "3 6", interactive: false }).addTo(allLayer.current);
      });
    }).catch(() => {});
    return () => { dead = true; };
  }, [allTrails, visible, mapReady, isHome]);

  // "Update all now".
  const waitLeft = ua?.nextAt ? Math.ceil((new Date(ua.nextAt).getTime() - now) / 60000) : 0;
  const updateAll = async () => {
    if (busy) return;
    if (waitLeft > 0) { setUaMsg(`Update all was used at ${timeIST(ua.lastAt)} by ${ua.lastBy}. Next one from ${timeIST(ua.nextAt)}.`); return; }
    setBusy(true);
    setUaMsg("Asking the phones…");
    try {
      const r = await requestUpdateAll();
      setUa(r.updateAll);
      if (!r.asked) { setUaMsg("All phones reported in the last 5 minutes."); await load(); return; }
      const replied = new Set();
      for (let i = 0; i < 9; i++) {
        await new Promise((res) => setTimeout(res, 10000));
        const d = await getMapData(r.requestedAt).catch(() => null);
        const got = d?.positions || [];
        got.forEach((g) => replied.add(keyOf(g)));
        if (got.length) {
          const byKey = new Map(got.map((g) => [keyOf(g), g]));
          setPins((old) => old.map((p) => (byKey.has(keyOf(p)) ? { ...p, lat: byKey.get(keyOf(p)).lat, lng: byKey.get(keyOf(p)).lng, at: byKey.get(keyOf(p)).at } : p)));
        }
        setUaMsg(`Asked ${r.asked} phone${r.asked === 1 ? "" : "s"} · ${Math.min(replied.size, r.asked)} replied`);
        setNow(Date.now());
        if (replied.size >= r.asked) break;
      }
      await load();
      setUaMsg(`Updated ${timeIST(new Date())} · ${Math.min(replied.size, r.asked)} of ${r.asked} replied${r.skippedFresh ? ` · ${r.skippedFresh} already fresh` : ""}`);
    } catch (e) {
      setUaMsg(e.message || "Could not ask the phones");
      load();
    } finally {
      setBusy(false);
    }
  };

  const listRows = useMemo(() => {
    const rank = { x: 0, r: 1, a: 2, g: 3 };
    return [...visible].sort((a, b) => (isHome ? 0 : rank[colourOf(a, now)] - rank[colourOf(b, now)]) || String(a.loanNumber).localeCompare(String(b.loanNumber), undefined, { numeric: true }));
  }, [visible, now, isHome]);
  const matches = q.trim() ? listRows.slice(0, 6) : [];
  const pick = (p) => { setSel(keyOf(p)); };

  const chip = (on) => ({ fontSize: 12, fontWeight: 800, padding: "6px 12px", borderRadius: 999, border: `1px solid ${on ? "#2563eb" : c.border}`, background: on ? "#2563eb" : c.card, color: on ? "#fff" : c.text, cursor: "pointer", whiteSpace: "nowrap" });
  const uaOff = busy || waitLeft > 0;

  const Card = selPin ? (
    <div ref={cardRef} onClick={(e) => e.stopPropagation()}
      style={{ background: c.card, color: c.text, border: `1px solid ${c.border}`, borderRadius: 14, padding: "10px 12px", boxShadow: "0 6px 20px rgba(0,0,0,0.18)", width: wide ? 300 : "auto", fontSize: 12 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 900 }}>
            <Link prefetch={false} href={loanPathFor(selPin.loanModel, selPin.loanId)} style={{ color: c.link, textDecoration: "underline" }}>{selPin.loanNumber}</Link> · {selPin.customerName}
          </div>
          <div style={{ marginTop: 3, display: "flex", flexWrap: "wrap", gap: 5, alignItems: "center", color: c.muted }}>
            {selPin.vehicleNumber && <i>({selPin.vehicleNumber})</i>}
            <span style={{ fontSize: 10, fontWeight: 800, padding: "1px 7px", borderRadius: 8, border: `1px solid ${selPin.status === "For Seizing" ? "#fde68a" : "#bbf7d0"}`, background: selPin.status === "For Seizing" ? "#fef3c7" : "#dcfce7", color: selPin.status === "For Seizing" ? "#b45309" : "#15803d" }}>{selPin.status}</span>
            {selPin.watched && <span style={{ fontSize: 10, fontWeight: 800, padding: "1px 7px", borderRadius: 8, background: "#ede9fe", color: "#5b21b6" }}>Watched</span>}
          </div>
          {selPin.mobileNumbers?.length > 0 && (
            <div style={{ marginTop: 5 }}>
              📞 {selPin.mobileNumbers.map((n, i) => (
                <span key={n}>{i > 0 && " · "}<a href={`tel:${n}`} style={{ color: c.link, fontWeight: 700, textDecoration: "none" }}>{n}</a></span>
              ))}
            </div>
          )}
          {!isHome && (
            <div style={{ marginTop: 5, color: selPin.uninstalled ? "#dc2626" : c.muted }}>
              {selPin.uninstalled ? "App uninstalled - last known spot " : "Updated "}{ago(selPin.at, now)} ({whenIST(selPin.at)})
            </div>
          )}
        </div>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
          <button type="button" aria-label="Close" onClick={() => setSel(null)} style={{ border: "none", background: "transparent", color: c.muted, fontSize: 16, cursor: "pointer", lineHeight: 1 }}>✕</button>
          <a href={`https://www.google.com/maps/dir/?api=1&destination=${selPin.lat},${selPin.lng}`} target="_blank" rel="noopener noreferrer" aria-label="Navigate"
            style={{ width: 40, height: 40, borderRadius: 999, background: "#2563eb", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", textDecoration: "none" }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 11l19-9-9 19-2-8-8-2z" /></svg>
          </a>
        </div>
      </div>
    </div>
  ) : null;

  const cardPos = { TL: { left: 10, top: 10 }, TR: { right: 56, top: 10 }, BL: { left: 10, bottom: 34 }, BR: { right: 56, bottom: 34 } }[corner];

  return (
    // isolation: the map's own layers (Leaflet uses z-index 400-1000) stay INSIDE this box, so the phone side menu
    // (z-index 100) and anything else the app opens always cover the map completely.
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, background: c.bg, isolation: "isolate", position: "relative", zIndex: 0 }}>
      <style jsx global>{`
        .sf-pin { position: absolute; border-radius: 50% 50% 50% 0; transform: rotate(-45deg); border: 2px solid #fff; box-shadow: 0 1px 4px rgba(0,0,0,0.35); display: flex; align-items: center; justify-content: center; }
        .sf-L { transform: rotate(45deg); font-family: Arial, Helvetica, sans-serif; font-weight: 700; color: #F59E0B; line-height: 1; letter-spacing: -0.5px;
          text-shadow: -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000, 0 -1px 0 #000, 0 1px 0 #000, -1px 0 0 #000, 1px 0 0 #000; }
        .sf-cl { width: 38px; height: 38px; border-radius: 50%; background: #378ADD; color: #fff; font: 700 14px Arial, sans-serif; display: flex; align-items: center; justify-content: center; border: 4px solid rgba(181, 212, 244, 0.9); box-sizing: border-box; }
        .leaflet-container { font-family: inherit; }
      `}</style>

      {/* Title + Update all now */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px 6px", flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 150 }}>
          <h1 style={{ fontSize: 20, fontWeight: 900, color: c.text, margin: 0 }}>🗺️ Full map</h1>
          <div style={{ fontSize: 11, color: c.muted }}>
            {loadedAt ? `Loaded ${timeIST(loadedAt)} · ${pins.length} phone${pins.length === 1 ? "" : "s"}${homes ? ` · ${homes.length} home${homes.length === 1 ? "" : "s"}` : ""}` : "Loading…"}
          </div>
        </div>
        <button type="button" onClick={updateAll}
          style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 900, padding: "9px 14px", borderRadius: 10, cursor: busy ? "wait" : "pointer",
            border: `2px solid ${uaOff ? "#94a3b8" : "#1e3a8a"}`, background: uaOff ? (isDarkMode ? "#334155" : "#e2e8f0") : "#2563eb", color: uaOff ? (isDarkMode ? "#cbd5e1" : "#475569") : "#fff",
            boxShadow: uaOff ? "none" : "0 2px 6px rgba(37,99,235,0.35)" }}>
          <span style={{ fontSize: 15 }}>⟳</span>
          {busy ? "Updating…" : waitLeft > 0 ? `Next in ${waitLeft} min` : "Update all now"}
        </button>
        {uaMsg && <div style={{ flexBasis: "100%", fontSize: 11, color: c.muted, textAlign: "right" }}>{uaMsg}</div>}
      </div>

      {/* Search + filters */}
      <div style={{ padding: "0 12px 8px", position: "relative" }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search loan no, name, vehicle"
          style={{ width: "100%", fontSize: 14, padding: "8px 12px", borderRadius: 10, border: `1px solid ${c.border}`, background: c.card, color: c.text, marginBottom: 8, boxSizing: "border-box" }} />
        {!wide && matches.length > 0 && (
          <div style={{ position: "absolute", left: 12, right: 12, top: 42, zIndex: 1200, background: c.card, border: `1px solid ${c.border}`, borderRadius: 10, boxShadow: "0 6px 20px rgba(0,0,0,0.2)" }}>
            {matches.map((p) => (
              <button key={keyOf(p)} type="button" onClick={() => { pick(p); setQ(""); }}
                style={{ display: "flex", width: "100%", gap: 8, alignItems: "center", padding: "8px 10px", border: "none", borderBottom: `1px solid ${c.border}`, background: "transparent", color: c.text, fontSize: 12, textAlign: "left", cursor: "pointer" }}>
                <span style={{ width: 10, height: 10, borderRadius: 999, background: isHome ? "#E1F5EE" : COL[colourOf(p, now)], border: isHome ? "2px solid #0F6E56" : "none", boxSizing: "border-box", flex: "none" }} />
                <span style={{ flex: 1 }}><b>{p.loanNumber}</b> · {p.customerName}{p.vehicleNumber ? <i style={{ color: c.muted }}> ({p.vehicleNumber})</i> : null}</span>
                {lettersOf(p) && <b className="sf-L" style={{ transform: "none", fontSize: 13 }}>{lettersOf(p)}</b>}
              </button>
            ))}
          </div>
        )}
        <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 2 }}>
          {FILTERS.map(([k, l]) => <button key={k} type="button" style={chip(filter === k)} onClick={() => { setSel(null); setFilter(k); }}>{l}</button>)}
          {wide && !isHome && <button type="button" style={chip(allTrails)} onClick={() => setAllTrails((v) => !v)}>Trails: all (faint)</button>}
        </div>
        {err && <div style={{ color: "#dc2626", fontSize: 12, marginTop: 6 }}>{err}</div>}
      </div>

      {/* List (tablet / computer) + map */}
      <div style={{ flex: 1, minHeight: 0, display: "flex", borderTop: `1px solid ${c.border}` }}>
        {wide && (
          <div style={{ width: 230, flex: "none", overflowY: "auto", borderRight: `1px solid ${c.border}`, background: c.card }}>
            {/* How many pins the chosen filter (and search) shows - tablet / computer list only */}
            <div style={{ position: "sticky", top: 0, zIndex: 1, background: c.card, borderBottom: `1px solid ${c.border}`, padding: "8px 10px", fontSize: 12, fontWeight: 800, color: c.text }}>
              {isHome && !homes ? "Loading homes…" : (
                <>
                  {listRows.length} {isHome ? (listRows.length === 1 ? "home" : "homes") : listRows.length === 1 ? "phone" : "phones"}
                  <span style={{ fontWeight: 600, color: c.muted }}> · {FILTERS.find(([k]) => k === filter)?.[1]}{q.trim() ? " + search" : ""}</span>
                </>
              )}
            </div>
            {listRows.length === 0 && <div style={{ padding: 12, fontSize: 12, color: c.muted }}>{isHome ? (homes ? "No saved homes here." : "Loading homes…") : loadedAt ? "No phones here." : "Loading…"}</div>}
            {listRows.map((p) => (
              <button key={keyOf(p)} type="button" onClick={() => pick(p)}
                style={{ display: "flex", width: "100%", gap: 8, alignItems: "center", padding: "8px 10px", border: "none", borderBottom: `1px solid ${c.border}`, background: keyOf(p) === sel ? c.hover : "transparent", color: c.text, fontSize: 12, textAlign: "left", cursor: "pointer" }}>
                <span style={{ width: 10, height: 10, borderRadius: 999, background: isHome ? "#E1F5EE" : COL[colourOf(p, now)], border: isHome ? "2px solid #0F6E56" : "none", boxSizing: "border-box", flex: "none" }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <b>{p.loanNumber}</b> · {p.customerName}
                  <span style={{ display: "block", fontSize: 11, color: c.muted }}>{isHome ? (p.vehicleNumber ? <i>{p.vehicleNumber}</i> : "Home") : <>{p.uninstalled ? "Uninstalled · " : ""}{ago(p.at, now)}</>}</span>
                </span>
                {lettersOf(p) && <b className="sf-L" style={{ transform: "none", fontSize: 13 }}>{lettersOf(p)}</b>}
              </button>
            ))}
          </div>
        )}
        <div style={{ flex: 1, minWidth: 0, position: "relative" }}>
          <div ref={boxRef} style={{ position: "absolute", inset: 0, zIndex: 0 }} />
          {/* Legend */}
          <div style={{ position: "absolute", left: 8, bottom: wide ? 8 : selPin ? "auto" : 8, top: !wide && selPin ? 8 : "auto", zIndex: 1000, background: "rgba(255,255,255,0.92)", borderRadius: 8, padding: "4px 8px", fontSize: 10, color: "#334155", display: "flex", gap: 8, flexWrap: "wrap", maxWidth: "calc(100% - 70px)", alignItems: "center" }}>
            {isHome
              ? <span style={{ display: "flex", alignItems: "center", gap: 3 }}><span style={{ width: 10, height: 10, borderRadius: 999, background: "#E1F5EE", border: "2px solid #0F6E56", boxSizing: "border-box" }} />customer home</span>
              : [["g", wide ? "under 1 h" : "1 h"], ["a", "1-24 h"], ["r", "1 day+"], ["x", "uninstalled"]].map(([k, l]) => (
                <span key={k} style={{ display: "flex", alignItems: "center", gap: 3 }}><span style={{ width: 9, height: 9, borderRadius: 999, background: COL[k] }} />{l}</span>
              ))}
            <span><b className="sf-L" style={{ transform: "none", fontSize: 12 }}>F</b> for seizing</span>
            <span><b className="sf-L" style={{ transform: "none", fontSize: 12 }}>W</b> watched</span>
          </div>
          {selPin && (wide
            ? <div style={{ position: "absolute", zIndex: 1100, ...cardPos }}>{Card}</div>
            : <div style={{ position: "absolute", left: 8, right: 8, bottom: 8, zIndex: 1100 }}>{Card}</div>)}
        </div>
      </div>
    </div>
  );
};

export default FullMap;
