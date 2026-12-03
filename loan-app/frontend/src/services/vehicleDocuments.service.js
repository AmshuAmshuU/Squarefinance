import apiHandler from "./api";

// Vehicle papers of a vehicle loan: RC Front, RC Back, Permit, FC, Insurance (one picture each).
export const getDocuments = async (loanId) => apiHandler(`/api/documents/${loanId}`, { method: "GET" });

export const setDocument = async (loanId, key, blob) => {
  const form = new FormData();
  form.append("doc", blob, `${key}.jpg`);
  return apiHandler(`/api/documents/${loanId}/${key}`, { method: "POST", body: form });
};

export const deleteDocument = async (loanId, key) => apiHandler(`/api/documents/${loanId}/${key}`, { method: "DELETE" });

// House photo (inside the House location card of a vehicle loan). Same approval rules as the papers.
export const getHousePhoto = async (loanId) => apiHandler(`/api/documents/${loanId}/house`, { method: "GET" });
export const setHousePhoto = async (loanId, blob) => setDocument(loanId, "housePhoto", blob);
export const deleteHousePhoto = async (loanId) => deleteDocument(loanId, "housePhoto");

// Picture taken while the loan is still being created; returns { token, thumbUrl }.
export const uploadTempHousePhoto = async (blob) => {
  const form = new FormData();
  form.append("doc", blob, "house.jpg");
  return apiHandler(`/api/documents/temp/house`, { method: "POST", body: form });
};
