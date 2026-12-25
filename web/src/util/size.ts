// The size limit of a test: a case's input or expected output, or a file's STDIN text.
import { MAX_TEST_BYTES } from '../api/types';

const encoder = new TextEncoder();

/** Whether a test's text is over MAX_TEST_BYTES (as UTF-8, as the server counts it). */
export function overTestLimit(text: string): boolean {
  if (text.length > MAX_TEST_BYTES) return true; // a UTF-16 unit is at least one UTF-8 byte
  if (text.length * 3 <= MAX_TEST_BYTES) return false; // and at most three
  return encoder.encode(text).length > MAX_TEST_BYTES;
}

/** A size in KB as shown: "16 KB", "16.1 KB" (rounded up: a size over the limit never reads as it). */
export function kilobytes(bytes: number): string {
  const kb = Math.ceil(bytes / 102.4) / 10;
  return `${Number.isInteger(kb) ? kb : kb.toFixed(1)} KB`;
}
