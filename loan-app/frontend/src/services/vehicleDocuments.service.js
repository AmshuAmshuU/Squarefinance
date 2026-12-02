import apiHandler from "./api";

// Vehicle papers of a vehicle loan: RC Front, RC Back, Permit, FC, Insurance (one picture each).
export const getDocuments = async (loanId) => apiHandler(`/api/documents/${loanId}`, { method: "GET" });

export const setDocument = async (loanId, key, blob) => {
  const form = new FormData();
  form.append("doc", blob, `${key}.jpg`);
  return apiHandler(`/api/documents/${loanId}/${key}`, { method: "POST", body: form });
};

export const deleteDocument = async (loanId, key) => apiHandler(`/api/documents/${loanId}/${key}`, { method: "DELETE" });
