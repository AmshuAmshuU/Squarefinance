"use client";
import React from "react";
import dynamic from "next/dynamic";
import AuthGuard from "../../../components/AuthGuard";
import Navbar from "../../../components/Navbar";
import Sidebar from "../../../components/Sidebar";
import { useUI } from "../../../context/UIContext";

// The map only works in the browser, so it is loaded there.
const FullMap = dynamic(() => import("../../../components/FullMap"), { ssr: false });

const FullMapPage = () => {
  const { isDarkMode } = useUI();
  return (
    <AuthGuard>
      <div className="flex" style={{ height: "100dvh", overflow: "hidden", background: isDarkMode ? "#0f172a" : "#f8fafc" }}>
        <Sidebar />
        <div className="flex-1 flex flex-col min-w-0" style={{ minHeight: 0 }}>
          <Navbar />
          <main style={{ flex: 1, minHeight: 0 }}>
            <FullMap />
          </main>
        </div>
      </div>
    </AuthGuard>
  );
};

export default FullMapPage;
