// Public (no login) fetch for the customer page opened from the permanent
// link. Deliberately NOT using services/api.js - that carries admin login
// logic that has no meaning for a customer.
const BASE_URL =
  process.env.NEXT_PUBLIC_API_BASE_URL === "undefined"
    ? ""
    : process.env.NEXT_PUBLIC_API_BASE_URL || "";

const buildUrl = (path) =>
  BASE_URL.endsWith("/") ? `${BASE_URL}${path.slice(1)}` : `${BASE_URL}${path}`;

export const getCustomerPage = async (token) => {
  const res = await fetch(buildUrl(`/api/customer-app/page/${encodeURIComponent(token)}`), { cache: "no-store" });
  const result = await res.json().catch(() => ({}));
  if (res.status === 404) {
    const e = new Error("invalid");
    e.code = "INVALID";
    throw e;
  }
  if (!res.ok || result.status !== "success") throw new Error(result.message || "Could not load");
  return result.data;
};

// "The app was just opened" - sent from the customer's phone, with its location
// when it allowed it. Never throws into the page: a failure here must not
// disturb what the customer sees.
export const recordAppOpen = async (token, coords) => {
  try {
    await fetch(buildUrl(`/api/customer-app/page/${encodeURIComponent(token)}/open`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(coords || {}),
    });
  } catch {
    /* ignore */
  }
};
