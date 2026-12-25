/**
 * QR helpers for mobile-access pairing / Desktop share surfaces.
 *
 * Static default import (not createRequire) so Desktop Host cold-start
 * esbuild can inline the CJS package into one file.
 */
import qrcodeGenerator from "qrcode-generator";

const qrcode = qrcodeGenerator as (
  typeNumber: number,
  errorCorrectionLevel: "L" | "M" | "Q" | "H",
) => {
  addData: (text: string) => void;
  make: () => void;
  createSvgTag: (
    cellSize?: number,
    margin?: number,
    alt?: string,
  ) => string;
};

export function qrSvgForText(text: string, alt = "QR"): string {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag(4, 2, alt);
}

export function qrDataUrlForText(text: string, alt = "QR"): string {
  const svg = qrSvgForText(text, alt);
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}
