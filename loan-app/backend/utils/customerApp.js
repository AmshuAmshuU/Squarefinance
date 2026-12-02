// The permanent per-loan link for the customer app (the one-page view a
// customer opens from the icon on their phone). One random token per loan,
// created together with the loan and NEVER changed (Karthik: "permanent, use
// the same link as many times as we want"). Completely separate from the
// older locationToken / /loan-update link, which keeps working as it is.
// 16 random characters = far too many combinations to guess.
const crypto = require("crypto");
const { getPublicAppUrl } = require("./customerLocation");

const generateCustomerToken = () => crypto.randomBytes(12).toString("base64url");

// Always the real live site address (same rule as the location link), never
// whatever address the staff member happened to be on.
const buildCustomerAppLink = (token) => `${getPublicAppUrl()}/c/${token}`;

module.exports = { generateCustomerToken, buildCustomerAppLink };
