import {
  amountInWords,
  parseAmount,
  parseAttendance,
  parseCategory,
  parseDate,
  parseMethod,
  parsePaperNo,
  parsePayment,
  parseYesNo,
  parseTaxes,
  paymentProblems,
  receiptNumber,
  registeredOnProblems,
  taxLines,
  taxesText,
  totalOf,
  receiptType,
  type PaymentValues,
} from './payment.js';

const today = '2026-11-26';
const none: PaymentValues = {
  payment: 'not_paid',
  amount: null,
  method: null,
  paidOn: null,
  transactionRef: null,
  payerName: null,
};
const paid = (over: Partial<PaymentValues> = {}): PaymentValues => ({
  ...none,
  payment: 'paid',
  amount: 250,
  ...over,
});
const fields = (values: PaymentValues, currency: string | null = 'INR') =>
  Object.fromEntries(
    paymentProblems(values, currency, today).map((p) => [p.field, p.errors]),
  );

describe('paymentProblems', () => {
  it('accepts a full paid fee, and an unpaid or waived one without details', () => {
    expect(
      fields(
        paid({
          method: 'bank_transfer',
          paidOn: '2026-11-20',
          transactionRef: 'TX-1',
          payerName: 'Ada',
        }),
      ),
    ).toEqual({});
    expect(fields(none)).toEqual({});
    expect(fields({ ...none, payment: 'waived' }, null)).toEqual({});
  });

  it('needs an amount and a currency (its own or the conference’s) for a paid fee', () => {
    expect(fields(paid({ amount: null }))).toEqual({
      amount: ['Enter the amount paid.'],
    });
    expect(fields(paid(), null).currency?.[0]).toMatch(/Choose the currency/);
    expect(fields(paid({ currency: 'USD' }), null)).toEqual({});
  });

  it('refuses a zero, negative, too large or over-precise amount', () => {
    expect(fields(paid({ amount: 0 })).amount).toBeDefined();
    expect(fields(paid({ amount: -5 })).amount).toBeDefined();
    expect(fields(paid({ amount: 1_000_000_000 })).amount).toEqual([
      'The amount is too large.',
    ]);
    expect(fields(paid({ amount: 10.005 })).amount).toEqual([
      'Use at most 2 decimals.',
    ]);
    expect(fields(paid({ amount: 0.1 + 0.2 }))).toEqual({}); // float noise is fine
  });

  it('keeps the details for a paid fee only', () => {
    const problems = fields({
      ...none,
      amount: 10,
      method: 'cash',
      paidOn: '2026-11-01',
      transactionRef: 'x',
      payerName: 'y',
      currency: 'USD',
    });
    expect(Object.keys(problems).sort()).toEqual(
      [
        'amount',
        'currency',
        'method',
        'paidOn',
        'payerName',
        'transactionRef',
      ].sort(),
    );
  });

  it('refuses a payment date in the future (one day of slack) or before 2000', () => {
    expect(fields(paid({ paidOn: '2026-11-27' }))).toEqual({});
    expect(fields(paid({ paidOn: '2026-11-28' })).paidOn).toEqual([
      'The payment date can’t be in the future.',
    ]);
    expect(fields(paid({ paidOn: '1999-12-31' })).paidOn).toBeDefined();
    expect(fields(paid({ paidOn: '2026-02-30' })).paidOn).toEqual([
      'Use a real date (YYYY-MM-DD).',
    ]);
  });
});

describe('reading an import', () => {
  it('knows the everyday words for each value, whatever the case or spacing', () => {
    expect(parsePayment('Not paid')).toBe('not_paid');
    expect(parsePayment('NOT-PAID')).toBe('not_paid');
    expect(parsePayment(' paid ')).toBe('paid');
    expect(parsePayment('Free')).toBe('waived');
    expect(parsePayment('half')).toBeUndefined();
    expect(parseMethod('UPI')).toBe('online');
    expect(parseMethod('Bank Transfer')).toBe('bank_transfer');
    expect(parseMethod('NEFT')).toBe('bank_transfer');
    expect(parseMethod('cheque')).toBeUndefined();
    expect(parseAttendance('Digital')).toBe('virtual');
    expect(parseAttendance('In person')).toBe('physical');
    expect(parseCategory('Co-author')).toBe('author');
    expect(parseCategory('Main author')).toBe('author');
    expect(parseCategory('Offline')).toBeUndefined();
    expect(parseMethod('Offline payment')).toBe('offline');
    expect(parseYesNo('YES')).toBe(true);
    expect(parseYesNo('not registered')).toBe(false);
    expect(parseYesNo('maybe')).toBeUndefined();
    expect(parseCategory('Student Participant')).toBe('student');
  });

  it('reads amounts with a currency or thousands separators, never guessing', () => {
    expect(parseAmount('250')).toBe(250);
    expect(parseAmount('1,250.50')).toBe(1250.5);
    expect(parseAmount('₹ 1,25,000')).toBe(125000);
    expect(parseAmount('Rs. 2,500')).toBe(2500);
    expect(parseAmount('USD 99')).toBe(99);
    expect(parseAmount('1,250,000')).toBe(1250000);
    // Could be read two ways, or isn't a number.
    expect(parseAmount('1,50')).toBeNull();
    expect(parseAmount('1.250,00')).toBeNull();
    expect(parseAmount('1.2.3')).toBeNull();
    expect(parseAmount('abc')).toBeNull();
  });

  it('reads dates as YYYY-MM-DD or day first', () => {
    expect(parseDate('2026-11-05')).toBe('2026-11-05');
    expect(parseDate('2026-1-5')).toBe('2026-01-05');
    expect(parseDate('05/11/2026')).toBe('2026-11-05');
    expect(parseDate('5.11.2026')).toBe('2026-11-05');
    expect(parseDate('31/02/2026')).toBeNull();
    expect(parseDate('11/05/26')).toBeNull();
  });

  it("reads a paper id with or without the conference's own prefix", () => {
    expect(parsePaperNo('APME-12', 'APME')).toBe(12);
    expect(parsePaperNo('apme 12', 'APME')).toBe(12);
    expect(parsePaperNo('#12', 'APME')).toBe(12);
    expect(parsePaperNo('12', 'APME')).toBe(12);
    expect(parsePaperNo('ICX-12', 'APME')).toBeNull();
    expect(parsePaperNo('0', 'APME')).toBeNull();
  });
});

describe('receiptType', () => {
  it('goes by the first bytes as well as the name', () => {
    expect(receiptType('r.pdf', Buffer.from('%PDF-1.7 ...'))).toEqual({
      mime: 'application/pdf',
      ext: 'pdf',
    });
    expect(
      receiptType('r.JPG', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0])),
    ).toEqual({ mime: 'image/jpeg', ext: 'jpg' });
    expect(receiptType('r.pdf', Buffer.from('<html>'))).toBeNull();
    expect(receiptType('r.exe', Buffer.from('%PDF-1.7'))).toBeNull();
  });
});

describe('amountInWords', () => {
  it('writes the sum the way the receipt says it', () => {
    expect(amountInWords(260, 'USD')).toBe('Two Hundred And Sixty');
    expect(amountInWords(1005, 'USD')).toBe('One Thousand And Five');
    expect(amountInWords(1250.5, 'USD')).toBe(
      'One Thousand Two Hundred And Fifty And Fifty Cents',
    );
    expect(amountInWords(2_500_000, 'EUR')).toBe(
      'Two Million Five Hundred Thousand',
    );
    expect(amountInWords(0.99, 'GBP')).toBe('Ninety Nine Pence');
    expect(amountInWords(0, 'USD')).toBe('Zero');
  });

  it('names only the minor units for an amount under one unit', () => {
    expect(amountInWords(0.5, 'USD')).toBe('Fifty Cents');
    expect(amountInWords(0.01, 'EUR')).toBe('One Cents');
    expect(amountInWords(0.25, 'INR')).toBe('Twenty Five Paise');
    expect(amountInWords(12345.67, 'GBP')).toBe(
      'Twelve Thousand Three Hundred And Forty Five And Sixty Seven Pence',
    );
  });

  it('uses lakh and crore for rupees', () => {
    expect(amountInWords(125000, 'INR')).toBe('One Lakh Twenty Five Thousand');
    expect(amountInWords(12_345_678.25, 'INR')).toBe(
      'One Crore Twenty Three Lakh Forty Five Thousand Six Hundred And Seventy Eight And Twenty Five Paise',
    );
  });
});

describe('taxes', () => {
  it('works out each tax on the fee and the total, to the cent', () => {
    const taxes = [
      { name: 'CGST', rate: 9 },
      { name: 'SGST', rate: 9 },
    ];
    expect(taxLines(260, taxes)).toEqual([
      { name: 'CGST', rate: 9, amount: 23.4 },
      { name: 'SGST', rate: 9, amount: 23.4 },
    ]);
    expect(totalOf(260, taxes)).toBe(306.8);
    expect(totalOf(99.99, [{ name: 'VAT', rate: 20 }])).toBe(119.99);
    expect(totalOf(250, [])).toBe(250);
  });

  it('takes taxes on a paid fee only, each named once with a rate above 0 and up to 100', () => {
    expect(fields(paid({ taxes: [{ name: 'GST', rate: 18 }] }))).toEqual({});
    expect(fields({ ...none, taxes: [{ name: 'GST', rate: 18 }] })).toEqual({
      taxes: ['Taxes can be added only when the fee is Paid.'],
    });
    expect(
      fields(
        paid({
          taxes: [
            { name: ' ', rate: 5 },
            { name: 'VAT', rate: 0 },
            { name: 'vat', rate: 120 },
            { name: 'Levy', rate: 1.2345 },
          ],
        }),
      ).taxes,
    ).toEqual([
      'Give each tax a name, e.g. GST or VAT.',
      'The rate of VAT must be more than 0%.',
      'vat is listed twice.',
      "The rate of vat can't be more than 100%.",
      'Use at most 3 decimals in the rate of Levy.',
    ]);
  });

  it('reads taxes as typed in a sheet', () => {
    expect(parseTaxes('GST 18%; VAT 5%')).toEqual([
      { name: 'GST', rate: 18 },
      { name: 'VAT', rate: 5 },
    ]);
    expect(parseTaxes('Service tax - 12.5%, GST: 18')).toEqual([
      { name: 'Service tax', rate: 12.5 },
      { name: 'GST', rate: 18 },
    ]);
    expect(parseTaxes('')).toEqual([]);
    expect(parseTaxes('No tax')).toEqual([]);
    expect(parseTaxes('GST')).toBeNull();
    expect(
      taxesText([
        { name: 'GST', rate: 18 },
        { name: 'VAT', rate: 5 },
      ]),
    ).toBe('GST 18%; VAT 5%');
  });
});

describe('registeredOnProblems', () => {
  it('takes a real, past date for someone registered', () => {
    expect(registeredOnProblems(true, '2026-11-20', today)).toEqual([]);
    expect(registeredOnProblems(false, null, today)).toEqual([]);
    expect(registeredOnProblems(false, '2026-11-20', today)).toEqual([
      'The registration date is only for someone registered.',
    ]);
    expect(registeredOnProblems(true, '2026-12-30', today)).toEqual([
      'The registration date can’t be in the future.',
    ]);
    expect(registeredOnProblems(true, '2026-02-31', today)).toEqual([
      'Use a real date (YYYY-MM-DD).',
    ]);
  });
});

describe('receiptNumber', () => {
  it('prints at least 4 digits', () => {
    expect(receiptNumber(1)).toBe('0001');
    expect(receiptNumber(1597)).toBe('1597');
    expect(receiptNumber(12345)).toBe('12345');
  });
});
