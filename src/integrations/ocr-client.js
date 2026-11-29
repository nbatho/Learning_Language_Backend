import { AppError, badRequest, unavailable } from '../shared/errors/app-error.js';

export const OCR_MAX_IMAGE_BYTES = 700 * 1024;
export const OCR_MAX_ENCODED_LENGTH = 4 * Math.ceil(OCR_MAX_IMAGE_BYTES / 3);
export const OCR_MAX_TEXT_LENGTH = 20000;
export const OCR_MAX_REGIONS = 100;

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function validateImage(image) {
  if (!BASE64.test(image) || image.length % 4 !== 0) throw badRequest('Image must be valid Base64.');
  const bytes = Buffer.from(image, 'base64');
  if (bytes.length > OCR_MAX_IMAGE_BYTES) throw new AppError(413, 'Image is too large.');
  if (!(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) && !bytes.subarray(0, 8).equals(PNG)) {
    throw badRequest('Image must be JPEG or PNG.');
  }
}

export function createOcrClient(config, fetchImpl = fetch) {
  return async function scanOcrImage(image) {
    if (config.OCR_PROVIDER !== 'paddle' || !config.OCR_BASE_URL || !config.OCR_API_KEY) {
      throw unavailable('OCR is not configured.');
    }
    validateImage(image);

    let response;
    try {
      response = await fetchImpl(new URL('/scan', config.OCR_BASE_URL), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-ocr-api-key': config.OCR_API_KEY },
        body: JSON.stringify({ image }),
        signal: AbortSignal.timeout(config.OCR_TIMEOUT_MS),
        redirect: 'error',
      });
    } catch {
      throw unavailable('OCR could not be reached. Please try again.');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 400) throw badRequest('OCR could not read this image.');
      if (response.status === 413) throw new AppError(413, 'Image is too large.');
      throw unavailable('OCR is temporarily unavailable. Please try again.');
    }

    const result = await response.json().catch(() => null);
    if (typeof result?.text !== 'string' || !Array.isArray(result.regions)) {
      throw unavailable('OCR returned an invalid result.');
    }
    const regions = result.regions.map((region) => typeof region?.text === 'string' ? region.text.trim() : '')
      .filter(Boolean).slice(0, OCR_MAX_REGIONS).map((text) => ({ text: text.slice(0, 1000) }));
    return { text: result.text.trim().slice(0, OCR_MAX_TEXT_LENGTH), regions };
  };
}
