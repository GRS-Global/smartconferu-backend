import { readReportText } from './ithenticate-report.js';

describe('readReportText', () => {
  it('reads a similarity report from its text, not its name', () => {
    const r = readReportText(
      'Page 2 of 40 - Integrity Overview Submission ID trn:oid::1 18% Overall Similarity The combined total of all matches',
    );
    expect(r).toMatchObject({
      kind: 'similarity',
      percent: 18,
      display: '18%',
    });
  });

  it('reads an AI writing report and its paraphrased share', () => {
    const r = readReportText(
      'Page 2 of 40 - AI Writing Overview 12 % detected as AI AI-paraphrased 3 % of the text',
    );
    expect(r).toMatchObject({
      kind: 'ai',
      percent: 12,
      display: '12%',
      paraphrased: 3,
      paraphrasedDisplay: '3%',
    });
  });

  it('keeps "*%" as printed and does not invent a number', () => {
    const r = readReportText('AI Writing Overview *% detected as AI');
    expect(r).toMatchObject({ kind: 'ai', percent: null, display: '*%' });
    const s = readReportText('Integrity Overview <1% Overall Similarity');
    expect(s).toMatchObject({ kind: 'similarity', percent: 1, display: '<1%' });
  });

  it('tells the two apart whichever is read first', () => {
    const sim = readReportText('Match Groupings 7% Overall Similarity');
    const ai = readReportText('AI Writing Overview 0% detected as AI');
    expect([sim.kind, ai.kind]).toEqual(['similarity', 'ai']);
    expect(ai.percent).toBe(0);
  });

  it('says unknown for a PDF that is neither', () => {
    expect(readReportText('Just a paper about graphs.')).toMatchObject({
      kind: 'unknown',
      percent: null,
      display: '',
    });
    expect(readReportText('')).toMatchObject({ kind: 'unknown' });
  });
});
