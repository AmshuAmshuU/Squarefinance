// Standalone fetch calls for the public, unauthenticated customer location
// page - deliberately NOT using services/api.js's apiHandler, which carries
// admin auth-token/refresh/redirect-to-login logic that has no meaning for
// a customer who was never logged in. sendLocationLinkToCustomer at the
// bottom is the one exception - it's a staff-facing action and does use
// apiHandler.
import apiHandler from "./api";

const BASE_URL =
  process.env.NEXT_PUBLIC_API_BASE_URL === "undefined"
    ? ""
    : process.env.NEXT_PUBLIC_API_BASE_URL || "";

const buildUrl = (path) =>
  BASE_URL.endsWith("/") ? `${BASE_URL}${path.slice(1)}` : `${BASE_URL}${path}`;

export const getLoanByLocationToken = async (token) => {
  const res = await fetch(buildUrl(`/api/location/${token}`));
  const result = await res.json();
  if (!res.ok || result.status !== "success") {
    throw new Error(result.message || "This link is no longer valid.");
  }
  return result.data;
};

export const updateLoanLocation = async (token, lat, lng) => {
  const res = await fetch(buildUrl(`/api/location/${token}`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lat, lng }),
  });
  const result = await res.json();
  if (!res.ok || result.status !== "success") {
    throw new Error(result.message || "Could not update location.");
  }
  return result.data;
};

export const sendLocationLinkToCustomer = async (loanModel, loanId) => {
  const res = await apiHandler(`/api/location/send/${loanModel}/${loanId}`, {
    method: "POST",
  });
  return res.data;
};

// The permanent customer-app link of one loan (staff-facing, uses apiHandler).
export const getCustomerAppLink = async (loanModel, loanId) => {
  const res = await apiHandler(`/api/customer-app/link/${loanModel}/${loanId}`);
  return res.data;
};

// The last 30 times the customer opened their app page (newest first), staff-facing.
export const getCustomerAppOpens = async (loanModel, loanId) => {
  const res = await apiHandler(`/api/customer-app/opens/${loanModel}/${loanId}`);
  return res.data;
};

// Super Admin: send a test notification to the customer app phone(s) of one loan.
export const sendCustomerTestNotification = async (loanModel, loanId) => {
  const res = await apiHandler(`/api/customer-app/test-notification/${loanModel}/${loanId}`, { method: "POST" });
  return res;
};

// Customer APP phone: its recent location reports (newest first), optionally only those after `since`.
export const getPhoneLocations = async (loanModel, loanId, { since, limit } = {}) => {
  const q = new URLSearchParams();
  if (since) q.set("since", since);
  if (limit) q.set("limit", String(limit));
  const res = await apiHandler(`/api/customer-app/phone-locations/${loanModel}/${loanId}${q.toString() ? `?${q}` : ""}`, { silent: true });
  return res.data;
};

// "Locate now": wakes the customer's phone so it reports its location at once (any staff member).
export const locatePhoneNow = async (loanModel, loanId) => {
  const res = await apiHandler(`/api/customer-app/locate-now/${loanModel}/${loanId}`, { method: "POST" });
  return res;
};
