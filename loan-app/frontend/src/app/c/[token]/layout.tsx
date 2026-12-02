import type { Metadata } from "next";

// The customer page must never show up in Google or any search. It also points the
// phone at this customer's own home-screen manifest (see manifest.webmanifest/route.js),
// so "Add to Home Screen" makes an icon that opens THIS page, not the staff login.
export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  return {
    title: "Square Finance",
    robots: { index: false, follow: false },
    manifest: `/c/${token}/manifest.webmanifest`,
    appleWebApp: { capable: true, title: "Square Finance", statusBarStyle: "default" },
    icons: { icon: "/pwa-icon-192.png", apple: "/pwa-icon-192.png" },
  };
}

export default function CustomerLayout({ children }: { children: React.ReactNode }) {
  return children;
}
