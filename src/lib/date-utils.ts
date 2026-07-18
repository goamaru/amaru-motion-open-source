const DATE_INPUT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function dateToInputValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function toDateInputValue(value: string | Date | null | undefined): string {
  if (!value) return "";
  if (value instanceof Date) return dateToInputValue(value);
  return value.slice(0, 10);
}

export function isValidDateInput(value: string | null | undefined): value is string {
  if (!value) return false;

  const match = DATE_INPUT_PATTERN.exec(value.slice(0, 10));
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const candidate = new Date(year, month - 1, day);

  return (
    candidate.getFullYear() === year &&
    candidate.getMonth() === month - 1 &&
    candidate.getDate() === day
  );
}

export function parseDateInput(value: string): Date {
  const dateValue = toDateInputValue(value);
  if (!isValidDateInput(dateValue)) {
    throw new Error(`Invalid date: ${value}`);
  }

  const [year, month, day] = dateValue.split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function compareDateInputs(left: string, right: string): number {
  return parseDateInput(left).getTime() - parseDateInput(right).getTime();
}

export function formatDateLabel(
  value: string,
  options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }
): string {
  return parseDateInput(value).toLocaleDateString("en-US", options);
}

export function dateInputTimestamp(value: string): number {
  return parseDateInput(value).getTime();
}

export function daysFromToday(value: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((parseDateInput(value).getTime() - today.getTime()) / DAY_MS);
}

export function validateOptionalDate(
  value: string | null | undefined,
  label: string
): string | null {
  if (value == null || value === "") return null;
  return isValidDateInput(value) ? null : `${label} must be a valid date`;
}

export function validateOrderedDates(
  start: string | null | undefined,
  end: string | null | undefined,
  message: string
): string | null {
  if (!start || !end) return null;
  if (!isValidDateInput(start) || !isValidDateInput(end)) return null;
  return compareDateInputs(end, start) > 0 ? null : message;
}
