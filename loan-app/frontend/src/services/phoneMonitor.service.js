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
// Full map: all pins / only positions that arrived since a time, one loan's 24-hour trail + house, every trail,
// and "Update all now" (shared 10-minute wait on the server).
export const getMapData = async (since) => (await apiHandler(`/api/customer-app/map${since ? `?since=${encodeURIComponent(since)}` : ""}`, { method: "GET", silent: !!since })).data;
export const getMapTrail = async (loanModel, loanId) => (await apiHandler(`/api/customer-app/map/trail/${loanModel}/${loanId}`, { method: "GET", silent: true })).data;
export const getMapTrails = async () => (await apiHandler("/api/customer-app/map/trails", { method: "GET", silent: true })).data;
export const requestUpdateAll = async () => (await apiHandler("/api/customer-app/map/update-all", { method: "POST", silent: true })).data;
export const getMapHomes = async () => (await apiHandler("/api/customer-app/map/homes", { method: "GET", silent: true })).data;
