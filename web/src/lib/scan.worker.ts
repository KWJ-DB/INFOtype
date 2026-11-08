/// <reference lib="webworker" />
/**
 * Decodes camera frames off the main thread, so the preview and the page stay smooth while scanning.
 * ZXing reads QR, Code 128, EAN and friends; jsQR is a second QR reader that copes well with labels
 * held at an angle, tilted away or lying flat.
 */
import { BarcodeFormat, BinaryBitmap, DecodeHintType, HybridBinarizer, MultiFormatReader, RGBLuminanceSource } from '@zxing/library';
import jsQR from 'jsqr';

const formats = [BarcodeFormat.QR_CODE, BarcodeFormat.CODE_128, BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.CODE_39, BarcodeFormat.UPC_A, BarcodeFormat.DATA_MATRIX];
const make = (tryHarder: boolean, qrOnly = false) => {
  const r = new MultiFormatReader();
  const h = new Map();
  h.set(DecodeHintType.POSSIBLE_FORMATS, qrOnly ? [BarcodeFormat.QR_CODE] : formats);
  if (tryHarder) h.set(DecodeHintType.TRY_HARDER, true);
  r.setHints(h);
  return r;
};
const fast = make(false);
const thorough = make(true);
const qrThorough = make(true, true);

function luminance(rgba: Uint8ClampedArray, w: number, h: number) {
  const out = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
  return out;
}
function zx(reader: MultiFormatReader, lum: Uint8ClampedArray, w: number, h: number) {
  try {
    return reader.decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(lum, w, h)))).getText();
  } catch {
    return null;
  } finally {
    reader.reset();
  }
}

self.onmessage = (e: MessageEvent<{ id: number; data: Uint8ClampedArray; w: number; h: number; hard: boolean; tilt: boolean }>) => {
  const { id, data, w, h, hard, tilt } = e.data;
  const lum = luminance(data, w, h);
  let text = zx(hard ? thorough : fast, lum, w, h);
  if (!text && hard) text = zx(qrThorough, lum, w, h);
  if (!text && tilt) text = jsQR(data, w, h, { inversionAttempts: hard ? 'attemptBoth' : 'dontInvert' })?.data || null;
  (self as unknown as Worker).postMessage({ id, text });
};
