import type { Metadata } from "next";

// The customer page must never show up in Google or any search.
export const metadata: Metadata = {
  title: "Square Finance",
  robots: { index: false, follow: false },
};

export default function CustomerLayout({ children }: { children: React.ReactNode }) {
  return children;
}
