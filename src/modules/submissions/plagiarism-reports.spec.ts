import { reportName, reportTag } from './plagiarism-reports.service.js';

describe('plagiarism report names', () => {
  it('takes the acronym without its year', () => {
    expect(reportTag('SmartCom 2027')).toBe('smartcom');
    expect(reportTag('ISBM2027')).toBe('isbm');
    expect(reportTag('ICTIS-2027')).toBe('ictis');
    expect(reportTag('2027')).toBe('conf');
  });

  it('names the reports after conference, paper number and kind', () => {
    expect(reportName('similarity', 'SmartCom 2027', 800, 'x.pdf')).toBe(
      'smartcom_800_plagiarism_similarity_report.pdf',
    );
    expect(reportName('ai', 'SmartCom 2027', 800, 'x.pdf')).toBe(
      'smartcom_800_plagiarism_ai_report.pdf',
    );
    expect(reportName('unknown', 'SmartCom 2027', 800, 'Other file.pdf')).toBe(
      'Other file.pdf',
    );
  });
});
