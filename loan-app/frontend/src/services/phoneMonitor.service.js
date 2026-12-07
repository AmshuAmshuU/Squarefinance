import apiHandler from "./api";

// Customer-app phones: events, "Watch this phone", red alerts, Device Health page.
export const getPhoneEvents = async (loanModel, loanId) => (await apiHandler(`/api/customer-app/phone-events/${loanModel}/${loanId}`)).data;
export const setPhoneWatch = async (loanModel, loanId, on, reason) =>
  apiHandler(`/api/customer-app/watch/${loanModel}/${loanId}`, { method: "POST", body: JSON.stringify({ on, reason }) });
export const getUnseenPhoneAlerts = async () => apiHandler("/api/customer-app/phone-alerts/unseen", { method: "GET", silent: true });
export const markPhoneAlertSeen = async (id) => apiHandler(`/api/customer-app/phone-alerts/${id}/seen`, { method: "POST", silent: true });
export const markAllPhoneAlertsSeen = async () => apiHandler("/api/customer-app/phone-alerts/seen-all", { method: "POST" });
export const getPhoneHealth = async () => (await apiHandler("/api/customer-app/phone-health")).data;
// Contacts or call log of a loan's customer-app phone ("contacts" | "calls").
export const getPhoneData = async (loanModel, loanId, part) => (await apiHandler(`/api/customer-app/phone-data/${loanModel}/${loanId}?part=${part}`)).data;
// "Update now": asks the phone to upload its contacts and call log straight away.
export const requestPhoneDataNow = async (loanModel, loanId) => apiHandler(`/api/customer-app/phone-data-now/${loanModel}/${loanId}`, { method: "POST" });
