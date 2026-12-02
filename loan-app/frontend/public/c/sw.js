// Service worker of the CUSTOMER app only (scope /c/). Separate from the staff worker
// (/sw.js) so the two never interfere. For now it only lets phones treat the customer
// page as an installable app; push reminders will be added here later.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
// Every request goes straight to the network - nothing is cached, so the customer
// always sees live EMI information.
self.addEventListener("fetch", () => {});
