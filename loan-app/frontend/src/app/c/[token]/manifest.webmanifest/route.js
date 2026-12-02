// The home-screen "app" of ONE customer. Each customer's link has its own manifest, so the
// icon they add to their phone opens THEIR OWN page (start_url) - never the staff login.
// No database lookup here on purpose: nothing about the customer is in this file.
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{16}$/;

export async function GET(_request, { params }) {
  const { token } = await params;
  if (!TOKEN_SHAPE.test(String(token || ""))) return new Response("Not found", { status: 404 });
  const manifest = {
    id: `/c/${token}`,
    name: "Square Finance",
    short_name: "Square Finance",
    description: "Your Square Finance loan",
    start_url: `/c/${token}`,
    scope: "/c/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#ffffff",
    theme_color: "#2563EB",
    icons: [
      { src: "/pwa-icon-192.png", sizes: "640x640", type: "image/png", purpose: "any" },
      { src: "/pwa-icon-512.png", sizes: "640x640", type: "image/png", purpose: "maskable" },
    ],
  };
  return new Response(JSON.stringify(manifest), {
    headers: { "Content-Type": "application/manifest+json", "Cache-Control": "public, max-age=3600" },
  });
}
