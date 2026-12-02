// Turns a phone picture of a paper (RC, permit, ...) into a JPEG that is still easy to read
// but small: longest side at most 1600 px, and under about 600 KB.
const MAX_SIDE = 1600;
const MAX_BYTES = 600 * 1024;

const loadBitmap = async (file) => {
  // "from-image" keeps the picture the right way up when the phone was held sideways
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      /* fall through to the older way */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not read that picture"));
      img.src = url;
    });
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
};

const toBlob = (canvas, quality) => new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));

export const compressDocument = async (file) => {
  const img = await loadBitmap(file);
  const w = img.width || img.naturalWidth;
  const h = img.height || img.naturalHeight;
  let smallest = null;
  for (const side of [MAX_SIDE, 1300]) {
    const scale = Math.min(1, side / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const q of [0.82, 0.72, 0.62, 0.52]) {
      const blob = await toBlob(canvas, q);
      if (!blob) continue;
      if (!smallest || blob.size < smallest.size) smallest = blob;
      if (blob.size <= MAX_BYTES) return blob;
    }
  }
  if (smallest && smallest.size <= 1100 * 1024) return smallest;
  throw new Error("Could not make the picture small enough - please try another one");
};
