import { ALLOWED_UPLOAD_MIMES, MAX_UPLOAD_BYTES } from "@capp/core";

export const ALLOWED_CERT_ACCEPT = ALLOWED_UPLOAD_MIMES.join(",");

export type CertFileError = "too_large" | "invalid_type";

type AllowedCertMime = (typeof ALLOWED_UPLOAD_MIMES)[number];

function isAllowedCertMime(mime: string): mime is AllowedCertMime {
  return (ALLOWED_UPLOAD_MIMES as readonly string[]).includes(mime);
}

/** Validates a picked certificate file up front so the form can explain the problem right beside the field. */
export function validateCertFile(file: File): CertFileError | null {
  if (!isAllowedCertMime(file.type)) return "invalid_type";
  if (file.size === 0 || file.size > MAX_UPLOAD_BYTES) return "too_large";
  return null;
}

export async function fileToUploadPayload(file: File): Promise<{
  fileName: string;
  mimeType: AllowedCertMime;
  base64Data: string;
}> {
  const err = validateCertFile(file);
  if (err === "too_large") throw new Error("File must be 5 MB or smaller");
  if (err === "invalid_type") throw new Error("Only PDF, JPEG, PNG, or WebP files are allowed");
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return {
    fileName: file.name,
    mimeType: file.type as AllowedCertMime,
    base64Data: btoa(binary),
  };
}

export function triggerFileDownload(file: File) {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
