import {
  attendanceMode,
  participantCategory,
  paymentMethod,
  paymentStatus,
} from '../../core/database/schema/index.js';
import { hasMaxDecimals } from '../../core/validation/validators.js';

/**
 * Registration fees as the chair records them, for accepted papers and for participants alike:
 * the rules a payment must follow, the words an import may use for each value, and the receipt
 * files that can be attached. Pure functions, unit tested in payment.spec.ts.
 */

export type PaymentStatus = (typeof paymentStatus.enumValues)[number];
export type PaymentMethod = (typeof paymentMethod.enumValues)[number];
export type AttendanceMode = (typeof attendanceMode.enumValues)[number];
export type ParticipantCategory =
  (typeof participantCategory.enumValues)[number];

export const PAYMENT_METHODS = paymentMethod.enumValues;
export const PARTICIPANT_CATEGORIES = participantCategory.enumValues;

/** The largest amount accepted (the column holds 12 digits, 2 after the point). */
export const MAX_AMOUNT = 1_000_000_000;

/** A tax on a payment as the chair records it: any name (GST, VAT, Sales tax…) and its rate in percent. */
export interface TaxValue {
  name: string;
  rate: number;
}

/** A tax as the receipt shows it: its amount worked out on the fee. */
export interface TaxLine extends TaxValue {
  amount: number;
}

/** The most taxes one payment takes. */
export const MAX_TAXES = 10;
export const MAX_TAX_NAME = 60;

const cents = (n: number) => Math.round(n * 100) / 100;

/** Each tax's amount on the fee (before tax), rounded to the cent. */
export function taxLines(
  amount: number,
  taxes: readonly TaxValue[],
): TaxLine[] {
  return taxes.map((t) => ({
    name: t.name,
    rate: t.rate,
    amount: cents((amount * t.rate) / 100),
  }));
}

/** What was received: the fee plus each of its taxes. */
export function totalOf(amount: number, taxes: readonly TaxValue[]): number {
  return cents(
    taxLines(amount, taxes).reduce((sum, t) => sum + t.amount, amount),
  );
}

/** A receipt number as printed: 1 → "0001", 12345 → "12345". */
export const receiptNumber = (no: number): string =>
  String(no).padStart(4, '0');

export interface PaymentValues {
  payment: PaymentStatus;
  currency?: string | null;
  /** The fee before tax. */
  amount: number | null;
  /** Taxes added on top of the fee (Paid only); left out: none. */
  taxes?: TaxValue[];
  method: PaymentMethod | null;
  /** YYYY-MM-DD. */
  paidOn: string | null;
  transactionRef: string | null;
  payerName: string | null;
}

export interface FieldProblem {
  field: string;
  errors: string[];
}

const DETAIL_FIELDS = [
  'amount',
  'currency',
  'method',
  'paidOn',
  'transactionRef',
  'payerName',
] as const;

/**
 * What is wrong with a payment, field by field (empty when it's fine):
 * - Paid needs an amount, and the conference needs a currency for it.
 * - The details (amount, method, date, transaction ID, payer) belong to a paid fee only.
 * - The payment date can't be in the future (one day of slack for time zones) or before 2000.
 */
export function paymentProblems(
  values: PaymentValues,
  currency: string | null,
  today: string,
): FieldProblem[] {
  const problems: FieldProblem[] = [];
  const add = (field: string, error: string) => {
    const known = problems.find((p) => p.field === field);
    if (known) known.errors.push(error);
    else problems.push({ field, errors: [error] });
  };
  if (values.payment === 'paid') {
    if (values.amount === null) {
      add('amount', 'Enter the amount paid.');
    } else if (!(values.currency ?? currency)) {
      add(
        'currency',
        'Choose the currency, or set the conference currency (conference details).',
      );
    }
  } else {
    for (const field of DETAIL_FIELDS) {
      if ((values[field] ?? null) !== null) {
        add(
          field,
          'Payment details can be filled in only when the fee is Paid.',
        );
      }
    }
    if ((values.taxes ?? []).length > 0) {
      add('taxes', 'Taxes can be added only when the fee is Paid.');
    }
  }
  for (const error of taxProblems(values.taxes ?? [])) add('taxes', error);
  if (values.amount !== null) {
    if (!Number.isFinite(values.amount) || values.amount <= 0) {
      add('amount', 'The amount must be more than 0.');
    } else if (values.amount >= MAX_AMOUNT) {
      add('amount', 'The amount is too large.');
    } else if (!hasMaxDecimals(values.amount, 2)) {
      add('amount', 'Use at most 2 decimals.');
    }
  }
  if (values.paidOn !== null) {
    if (!isDate(values.paidOn)) {
      add('paidOn', 'Use a real date (YYYY-MM-DD).');
    } else if (values.paidOn > addDays(today, 1)) {
      add('paidOn', 'The payment date can’t be in the future.');
    } else if (values.paidOn < '2000-01-01') {
      add('paidOn', 'The payment date is too far in the past.');
    }
  }
  return problems;
}

/**
 * What is wrong with a payment's taxes: at most 10, each with a name (once) and a rate above 0
 * and up to 100 percent, with at most 3 decimals.
 */
export function taxProblems(taxes: readonly TaxValue[]): string[] {
  const errors: string[] = [];
  if (taxes.length > MAX_TAXES) errors.push(`Add at most ${MAX_TAXES} taxes.`);
  const seen = new Set<string>();
  for (const t of taxes) {
    const name = t.name.trim();
    if (!name) errors.push('Give each tax a name, e.g. GST or VAT.');
    else if (name.length > MAX_TAX_NAME)
      errors.push(`A tax name is at most ${MAX_TAX_NAME} characters.`);
    else if (seen.has(name.toLowerCase()))
      errors.push(`${name} is listed twice.`);
    seen.add(name.toLowerCase());
    if (!Number.isFinite(t.rate) || t.rate <= 0)
      errors.push(`The rate of ${name || 'a tax'} must be more than 0%.`);
    else if (t.rate > 100)
      errors.push(`The rate of ${name || 'a tax'} can't be more than 100%.`);
    else if (!hasMaxDecimals(t.rate, 3))
      errors.push(`Use at most 3 decimals in the rate of ${name || 'a tax'}.`);
  }
  return errors;
}

/**
 * What is wrong with a registration date: only someone registered has one, and it is a real day,
 * not in the future (one day of slack for time zones) or before 2000.
 */
export function registeredOnProblems(
  registered: boolean,
  registeredOn: string | null,
  today: string,
): string[] {
  if (registeredOn === null) return [];
  if (!registered)
    return ['The registration date is only for someone registered.'];
  if (!isDate(registeredOn)) return ['Use a real date (YYYY-MM-DD).'];
  if (registeredOn > addDays(today, 1))
    return ['The registration date can’t be in the future.'];
  if (registeredOn < '2000-01-01')
    return ['The registration date is too far in the past.'];
  return [];
}

/**
 * Taxes as typed in a sheet: "GST 18%; VAT 5%", "GST: 18", "Service tax - 12.5%" (each a name and
 * a rate, separated by ";", "," or a new line). Empty, "None", "No tax" or "-": no tax. null when
 * a part can't be read.
 */
export function parseTaxes(text: string): TaxValue[] | null {
  const value = text.trim();
  if (!value || /^(none|no|no tax|nil|-|—|0|0%)$/i.test(value)) return [];
  const taxes: TaxValue[] = [];
  for (const part of value.split(/[;\n]|,(?!\d)/)) {
    const item = part.trim();
    if (!item) continue;
    const match = /^(.*?[^\s:=-])\s*[:=-]?\s*(\d+(?:\.\d+)?)\s*%?$/.exec(item);
    if (!match) return null;
    taxes.push({ name: match[1].trim(), rate: Number(match[2]) });
  }
  return taxes;
}

/** Taxes as a sheet cell: "GST 18%; VAT 5%" ('' for none). */
export const taxesText = (taxes: readonly TaxValue[]): string =>
  taxes.map((t) => `${t.name} ${t.rate}%`).join('; ');

/** A calendar date written YYYY-MM-DD that exists (no 31 February). */
export function isDate(text: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export const todayUtc = (now = new Date()) => now.toISOString().slice(0, 10);

// Reading an import ---------------------------------------------------------------------------

/** "Not paid", "not_paid", "NOT-PAID" → "not paid": how cells are compared. */
const words = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');

const PAYMENT_WORDS: Record<string, PaymentStatus> = {
  paid: 'paid',
  'not paid': 'not_paid',
  unpaid: 'not_paid',
  pending: 'not_paid',
  waived: 'waived',
  free: 'waived',
};
const METHOD_WORDS: Record<string, PaymentMethod> = {
  'bank transfer': 'bank_transfer',
  bank: 'bank_transfer',
  'wire transfer': 'bank_transfer',
  neft: 'bank_transfer',
  rtgs: 'bank_transfer',
  online: 'online',
  'online payment': 'online',
  offline: 'offline',
  'offline payment': 'offline',
  upi: 'online',
  paypal: 'online',
  card: 'card',
  'credit card': 'card',
  'debit card': 'card',
  cash: 'cash',
  other: 'other',
};
const ATTENDANCE_WORDS: Record<string, AttendanceMode> = {
  physical: 'physical',
  'in person': 'physical',
  offline: 'physical',
  virtual: 'virtual',
  digital: 'virtual',
  online: 'virtual',
};
const CATEGORY_WORDS: Record<string, ParticipantCategory> = {
  standard: 'standard',
  'standard participant': 'standard',
  delegate: 'standard',
  student: 'student',
  'student participant': 'student',
  author: 'author',
  'main author': 'author',
  'paper author': 'author',
  'co author': 'author',
  coauthor: 'author',
  'co author participant': 'author',
  'coauthor participant': 'author',
};

const pick =
  <T>(table: Record<string, T>) =>
  (text: string): T | undefined =>
    table[words(text)];

export const parsePayment = pick(PAYMENT_WORDS);
export const parseMethod = pick(METHOD_WORDS);
export const parseAttendance = pick(ATTENDANCE_WORDS);
export const parseCategory = pick(CATEGORY_WORDS);

/**
 * "1,250.50", "₹ 1,25,000", "Rs. 1250", "USD 99" → 1250.5 / 125000 / 1250 / 99. Commas count
 * only as thousands separators (US or Indian grouping); anything else that could be read two
 * ways ("1,50", "1.250,00") is null, so a money value is never guessed.
 */
export function parseAmount(text: string): number | null {
  const cleaned = text.replace(/[^\d.,-]/g, '').replace(/^[.,]+/, '');
  const plain = /^-?\d+(\.\d+)?$/;
  const grouped = /^-?\d{1,3}(,\d{2,3})*,\d{3}(\.\d+)?$/;
  if (!plain.test(cleaned) && !grouped.test(cleaned)) return null;
  return Number(cleaned.replace(/,/g, ''));
}

/**
 * A payment date as typed in a sheet: YYYY-MM-DD, or day first (DD/MM/YYYY, DD-MM-YYYY,
 * DD.MM.YYYY), the way dates are written where our conferences are held. null when unreadable.
 */
export function parseDate(text: string): string | null {
  const value = text.trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  const dayFirst = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(value);
  const parts = iso
    ? [iso[1], iso[2], iso[3]]
    : dayFirst
      ? [dayFirst[3], dayFirst[2], dayFirst[1]]
      : null;
  if (!parts) return null;
  const date = `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
  return isDate(date) ? date : null;
}

/**
 * The paper number in a paper id as written in a sheet: "APME-12", "apme 12", "#12" or "12".
 * A prefix must be the conference's own (null otherwise, as for anything unreadable).
 */
export function parsePaperNo(text: string, prefix: string): number | null {
  let rest = text.trim().replace(/^#\s*/, '');
  if (rest.toUpperCase().startsWith(prefix.toUpperCase())) {
    rest = rest.slice(prefix.length).replace(/^[\s-]+/, '');
  }
  if (!/^\d{1,9}$/.test(rest)) return null;
  const no = Number(rest);
  return no > 0 ? no : null;
}

// Receipts -----------------------------------------------------------------------------------

/** Receipt files: PDF or an image, told apart by their first bytes, not only their name. */
const RECEIPT_TYPES = [
  {
    ext: ['.pdf'],
    mime: 'application/pdf',
    magic: (b: Buffer) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  },
  {
    ext: ['.jpg', '.jpeg'],
    mime: 'image/jpeg',
    magic: (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    ext: ['.png'],
    mime: 'image/png',
    magic: (b: Buffer) =>
      b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  },
  {
    ext: ['.webp'],
    mime: 'image/webp',
    magic: (b: Buffer) =>
      b.subarray(0, 4).toString('latin1') === 'RIFF' &&
      b.subarray(8, 12).toString('latin1') === 'WEBP',
  },
];

/** The receipt's content type and extension, or null when it isn't a PDF, JPG, PNG or WebP. */
export function receiptType(
  fileName: string,
  data: Buffer,
): { mime: string; ext: string } | null {
  const ext = /\.[^.]+$/.exec(fileName.toLowerCase())?.[0] ?? '';
  const type = RECEIPT_TYPES.find((t) => t.ext.includes(ext) && t.magic(data));
  return type ? { mime: type.mime, ext: type.ext[0].slice(1) } : null;
}

export function receiptContentType(fileName: string): string {
  const ext = /\.[^.]+$/.exec(fileName.toLowerCase())?.[0] ?? '';
  return (
    RECEIPT_TYPES.find((t) => t.ext.includes(ext))?.mime ??
    'application/octet-stream'
  );
}

// Receipts' amount in words -----------------------------------------------------------------------

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = [
  '',
  '',
  'Twenty',
  'Thirty',
  'Forty',
  'Fifty',
  'Sixty',
  'Seventy',
  'Eighty',
  'Ninety',
];

/** 0–999 in words ("Two Hundred And Sixty"); '' for 0. */
function hundreds(n: number): string {
  const parts: string[] = [];
  if (n >= 100) parts.push(`${ONES[Math.floor(n / 100)]} Hundred`);
  const rest = n % 100;
  const tail =
    rest < 20
      ? ONES[rest]
      : [TENS[Math.floor(rest / 10)], ONES[rest % 10]]
          .filter(Boolean)
          .join(' ');
  if (tail) parts.push(parts.length > 0 ? `And ${tail}` : tail);
  return parts.join(' ');
}

/** Words of a whole number, Indian grouping for INR (Lakh, Crore), international for the rest. */
function wholeInWords(n: number, indian: boolean): string {
  if (n === 0) return 'Zero';
  const groups: [number, string][] = indian
    ? [
        [10_000_000, 'Crore'],
        [100_000, 'Lakh'],
        [1000, 'Thousand'],
      ]
    : [
        [1_000_000_000, 'Billion'],
        [1_000_000, 'Million'],
        [1000, 'Thousand'],
      ];
  const parts: string[] = [];
  let rest = n;
  for (const [size, name] of groups) {
    if (rest >= size) {
      const count = Math.floor(rest / size);
      // A crore count can itself be over 999 (e.g. 1,000 crore): written in words again.
      parts.push(
        `${count >= 1000 ? wholeInWords(count, indian) : hundreds(count)} ${name}`,
      );
      rest %= size;
    }
  }
  if (rest > 0) {
    const words = hundreds(rest);
    parts.push(parts.length > 0 && rest < 100 ? `And ${words}` : words);
  }
  return parts.join(' ');
}

/** The minor unit of a currency, for the words after the point ("And Fifty Cents"). */
const MINOR_UNITS: Record<string, string> = {
  USD: 'Cents',
  EUR: 'Cents',
  AUD: 'Cents',
  CAD: 'Cents',
  SGD: 'Cents',
  NZD: 'Cents',
  HKD: 'Cents',
  GBP: 'Pence',
  INR: 'Paise',
  THB: 'Satang',
  MYR: 'Sen',
  IDR: 'Sen',
  JPY: '',
  CNY: 'Fen',
  AED: 'Fils',
};

/**
 * A receipt's amount in words: 260 USD → "Two Hundred And Sixty"; 1250.5 USD → "One Thousand Two
 * Hundred And Fifty And Fifty Cents"; 0.5 USD → "Fifty Cents"; 125000 INR → "One Lakh Twenty Five Thousand".
 */
export function amountInWords(amount: number, currency: string): string {
  const cents = Math.round(amount * 100);
  const whole = Math.floor(cents / 100);
  const minor = cents % 100;
  const words = wholeInWords(whole, currency === 'INR');
  if (minor === 0) return words;
  const unit = MINOR_UNITS[currency] ?? 'Cents';
  const minorWords = `${hundreds(minor)}${unit ? ` ${unit}` : ''}`;
  // Under one unit there is no whole part to name: 0.5 USD → "Fifty Cents".
  return whole === 0 ? minorWords : `${words} And ${minorWords}`;
}

const YES_NO: Record<string, boolean> = {
  yes: true,
  y: true,
  true: true,
  registered: true,
  no: false,
  n: false,
  false: false,
  'not registered': false,
};

/** "Yes" / "No" (and the like) as typed in a sheet; undefined when unreadable. */
export const parseYesNo = (text: string): boolean | undefined =>
  YES_NO[words(text)];
