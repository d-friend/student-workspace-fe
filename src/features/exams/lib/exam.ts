// Luyện đề (documents/exam-sheet/spec-v3.md): the rules the pages share.
import type { ExamItem, SheetAnswer } from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";

export const MAX_PDF_BYTES = 10 * 1024 * 1024;
export const TIME_CHIPS = [15, 45, 60, 90];
export const MIN_MINUTES = 5;
export const MAX_MINUTES = 180;
export const WARN_MS = 5 * 60_000;
export const POLL_MS = 2000;

export const MAX_EXAM_PHOTOS = 20; // Mirrors backend exam_max_pages.

// HEIC from a phone can arrive without a type.
export const isPhoto = (file: File) => file.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name);

export function pdfError(file: File): string | null {
  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) return copy.examNotPdf;
  return file.size > MAX_PDF_BYTES ? copy.examTooBig : null;
}

export const readBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

const MINUTES = { choice: 1.5, true_false: 3, match: 3, short: 3, essay: 5 }; // essay: per part

export function suggestedMinutes(items: ExamItem[]): number {
  const sum = items.reduce((total, item) => total + MINUTES[item.kind] * (item.kind === "essay" ? item.question.parts?.length || 1 : 1), 0);
  return TIME_CHIPS.reduce((best, chip) => Math.abs(chip - sum) < Math.abs(best - sum) ? chip : best);
}

export function clock(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const letter = (index: number) => "abcdefghij"[index];

/** What the student entered, for a review card. Null when there is nothing to show. */
export function saidText(item: ExamItem, answer: SheetAnswer | undefined, words: typeof copy = copy): string | null {
  const entries = (Array.isArray(answer) ? answer : []).map((value, i) => ({ value, i }))
    .filter(({ value }) => value !== null && value !== "unknown" && value !== "done");
  if (item.kind === "choice") return typeof answer === "number" ? words.examYouChose(letter(answer).toUpperCase()) : null;
  if (item.kind === "short") return typeof answer === "string" && answer !== "unknown" ? words.examYouWrote(answer) : null;
  if (!entries.length) return null;
  if (item.kind === "true_false") return words.examYouChose(entries.map(({ value, i }) => `${letter(i)}) ${value ? words.sheetTrue : words.sheetFalse}`).join(", "));
  if (item.kind === "match") return words.examYouChose(entries.map(({ value, i }) => `${i + 1}-${letter(value as number)}`).join(", "));
  const parts = item.question.parts ?? [];
  return words.examYouWrote(entries.map(({ value, i }) => parts.length > 1 ? `${parts[i]?.label}) ${value}` : String(value)).join("; "));
}
