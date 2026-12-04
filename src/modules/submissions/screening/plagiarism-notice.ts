import { escapeHtml } from '../../../core/email/email-render.js';

/**
 * The words of the Plagiarism Check "revision required" email: the same format for every conference.
 * What changes is the data (acronym, percentages, limits, deadline, contact, place) and which findings the
 * paper has: a similarity above the conference's limit, AI-paraphrased content above its limit, or both,
 * in which case one email carries both. The frontend's composeScreeningDraft (Send Email dialog) writes
 * the same text, so the chair sees what the author gets.
 */

export interface PlagiarismFigures {
  /** The percentages read from the iThenticate reports (null: not read / printed as "*%"). */
  similarity: number | null;
  ai: number | null;
  /** The conference's limits (Screening settings). */
  similarityLimit: number;
  aiLimit: number;
}

export type PlagiarismIssue = 'similarity' | 'ai';

/** Which of the two figures is over the conference's limit. */
export function plagiarismIssues(f: PlagiarismFigures): PlagiarismIssue[] {
  const out: PlagiarismIssue[] = [];
  if (f.similarity != null && f.similarity > f.similarityLimit) {
    out.push('similarity');
  }
  if (f.ai != null && f.ai > f.aiLimit) {
    out.push('ai');
  }
  return out;
}

/** The figures of a version's screening record against the conference's limits (a figure not read is null). */
export function plagiarismFigures(
  record: { report?: { similarity?: unknown; ai?: unknown } | null },
  p: { limits: { similarityLimit: number; aiLimit: number } },
): PlagiarismFigures {
  const num = (v: unknown) => {
    const n =
      typeof v === 'number' ? v : v == null || v === '' ? null : Number(v);
    return n == null || Number.isNaN(n) ? null : n;
  };
  return {
    similarity: num(record.report?.similarity),
    ai: num(record.report?.ai),
    similarityLimit: p.limits.similarityLimit,
    aiLimit: p.limits.aiLimit,
  };
}

/**
 * Which version of a Plagiarism Check revision email fits the report (TEMPLATE_VERSIONS): '' (the email's
 * own text) when only the similarity is over its limit, "ai" when only the AI content is, "both", or
 * "other" when neither is (or no figure was read).
 */
export function plagiarismVersion(
  f: PlagiarismFigures,
): '' | 'ai' | 'both' | 'other' {
  const issues = plagiarismIssues(f);
  const sim = issues.includes('similarity');
  const ai = issues.includes('ai');
  return sim && ai ? 'both' : ai ? 'ai' : sim ? '' : 'other';
}

const CHECK_WITH_TOOL =
  'we strongly recommend checking the revised paper using a recognized plagiarism-detection tool such as iThenticate or Turnitin before sending it to us.';

export interface PlagiarismWording {
  /** "Similarity", "AI" or "Similarity & AI" (the subject's first word); "Plagiarism" when no figure is over its limit. */
  kind: string;
  /** The paragraphs that say what was found, as HTML. */
  findingsHtml: string;
  /** "Kindly ensure …" */
  closingRequest: string;
  /** "For your reference, … report … attached …" */
  reportNote: string;
  /** "Thank you for …" */
  thanks: string;
}

const para = (text: string) => `<p>${escapeHtml(text)}</p>`;

/** Which email of the request: the first, Reminder 1, Reminder 2 (the last day), or the chair's Last chance after the deadline. */
export type PlagiarismStep = 'main' | 'reminder' | 'last' | 'final';

/**
 * The standard wording of one email of the Plagiarism Check request. The reminders and the last chance
 * keep the format of the first email (same greeting, requirements and signature) and say, in their own
 * words, what is still open and by when.
 */
export function plagiarismWording(
  f: PlagiarismFigures,
  step: PlagiarismStep = 'main',
): PlagiarismWording {
  const first = mainWording(f);
  if (step === 'main') {
    return first;
  }
  const issues = plagiarismIssues(f);
  const sim = issues.includes('similarity');
  const ai = issues.includes('ai');
  const status: string[] = [];
  if (sim) {
    status.push(
      `As communicated earlier, the overall similarity in your manuscript is approximately ${f.similarity}%, against the conference requirement of within ${f.similarityLimit}%.`,
    );
  }
  if (ai) {
    status.push(
      `As communicated earlier, the AI-paraphrased content in your manuscript is ${f.ai}%, against the conference requirement of not more than ${f.aiLimit}%.`,
    );
  }
  if (!sim && !ai) {
    status.push(
      'As communicated earlier, your manuscript contains a level of similarity or AI-paraphrased content that is higher than the conference accepts.',
    );
  }
  const todo =
    sim && ai
      ? 'Please revise the manuscript carefully, reduce the similarity and rewrite the affected sections so that it reflects your own original academic writing.'
      : ai
        ? 'Please revise the affected sections so that the manuscript reflects your own original academic writing.'
        : sim
          ? 'Please revise the manuscript carefully and reduce the similarity.'
          : 'Please revise the manuscript carefully.';
  const intro = {
    reminder:
      'This is a gentle reminder that we are still awaiting the revised version of your manuscript.',
    last: 'This is a final reminder: today is the last day to submit the revised version of your manuscript.',
    final:
      'The deadline for the revised version of your manuscript has passed. We would still like to keep your paper with us, so we are giving you one last chance.',
  }[step];
  const closing = {
    reminder:
      'Kindly submit the revised version within the specified deadline to avoid any delay in further processing.',
    last: 'If the revised version does not reach us today, the processing of your paper may be delayed. If you need a little more time, please reply to this email and let us know.',
    final:
      'Please submit the revised version by the new deadline above. If we do not receive it by then, we will not be able to take your paper further.',
  }[step];
  const report =
    sim && ai
      ? 'the plagiarism/similarity and AI reports have'
      : ai
        ? 'the relevant report has'
        : 'the plagiarism/similarity report has';
  return {
    kind: first.kind,
    findingsHtml: [
      intro,
      ...status,
      `${todo} We recommend checking the revised paper using a recognized plagiarism-detection tool such as iThenticate or Turnitin before sending it to us.`,
    ]
      .map(para)
      .join(''),
    closingRequest: closing,
    reportNote: `For your convenience, ${report} been attached to this email again.`,
    thanks:
      step === 'final'
        ? 'Thank you for your understanding and cooperation.'
        : 'Thank you for your prompt attention and cooperation.',
  };
}

function mainWording(f: PlagiarismFigures): PlagiarismWording {
  const issues = plagiarismIssues(f);
  const sim = issues.includes('similarity');
  const ai = issues.includes('ai');
  const simSentence = `As per the conference requirements, the overall similarity should generally be within ${f.similarityLimit}%. However, the current similarity level in your manuscript is approximately ${f.similarity}%, which exceeds the permitted range.`;
  const aiSentence = `According to our conference requirements, the AI-paraphrased content should not exceed ${f.aiLimit}%. The current report indicates ${f.ai}% AI-paraphrased content, which suggests that a substantial portion of the manuscript may have been modified using an AI-based paraphrasing or word-spinning tool.`;

  if (sim && ai) {
    return {
      kind: 'Similarity & AI',
      findingsHtml: [
        'During the final review and quality assessment of your manuscript, we identified a higher-than-acceptable level of similarity, as well as a significantly high level of AI-paraphrased content, in the submitted paper.',
        simSentence,
        aiSentence,
        `We therefore request you to revise the manuscript carefully, reduce the similarity and rewrite the affected sections so that the manuscript reflects your own original academic writing, before resubmission. For an accurate assessment, ${CHECK_WITH_TOOL}`,
      ]
        .map(para)
        .join(''),
      closingRequest:
        'Kindly ensure that the revised version meets the required similarity and AI-content criteria and is submitted within the specified deadline to avoid any delay in further processing.',
      reportNote:
        'For your reference, the plagiarism/similarity and AI reports have been attached to this email.',
      thanks: 'Thank you for your prompt attention and cooperation.',
    };
  }
  if (ai) {
    return {
      kind: 'AI',
      findingsHtml: [
        'As part of the final quality assessment of your manuscript, we identified a significantly high level of AI-paraphrased content in the submitted paper.',
        aiSentence,
        'Kindly revise the affected sections and ensure that the manuscript reflects your own original academic writing before resubmission. We also recommend checking the revised manuscript using a standard plagiarism-checking tool such as iThenticate or Turnitin before submitting it to us.',
      ]
        .map(para)
        .join(''),
      closingRequest:
        'We request you to strictly follow the deadline and ensure that the revised manuscript meets the required standards before submission.',
      reportNote:
        'For your reference, the relevant report has been attached to this email.',
      thanks: 'Thank you for your prompt cooperation.',
    };
  }
  if (sim) {
    return {
      kind: 'Similarity',
      findingsHtml: [
        'During the final review and quality assessment of your manuscript, we identified a higher-than-acceptable level of similarity in the submitted paper.',
        simSentence,
        `We therefore request you to revise the manuscript carefully and reduce the similarity before resubmission. For an accurate assessment, ${CHECK_WITH_TOOL}`,
      ]
        .map(para)
        .join(''),
      closingRequest:
        'Kindly ensure that the revised version meets the required similarity criteria and is submitted within the specified deadline to avoid any delay in further processing.',
      reportNote:
        'For your reference, the plagiarism/similarity report has been attached to this email.',
      thanks: 'Thank you for your prompt attention and cooperation.',
    };
  }
  // The chair asked for a revision but no figure is over its limit (or none was read): no numbers are claimed.
  return {
    kind: 'Plagiarism',
    findingsHtml: [
      'During the final review and quality assessment of your manuscript, we identified a level of similarity or AI-paraphrased content that is higher than the conference accepts.',
      `We therefore request you to revise the manuscript carefully before resubmission. For an accurate assessment, ${CHECK_WITH_TOOL}`,
    ]
      .map(para)
      .join(''),
    closingRequest:
      'Kindly ensure that the revised version meets the required criteria and is submitted within the specified deadline to avoid any delay in further processing.',
    reportNote:
      'For your reference, the plagiarism/similarity report has been attached to this email.',
    thanks: 'Thank you for your prompt attention and cooperation.',
  };
}

/**
 * "10 February 2027, 11:59:59 PM London time": the day the chair set, to the end of that day, in the
 * conference's time zone (the part of "London | GMT +00:00" before the bar). Without a day: "".
 */
export function longDeadline(day: string, timezone: string | null): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(day)) {
    return '';
  }
  const date = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const label = (timezone ?? '').split('|')[0].trim();
  const when = date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return `${when}, 11:59:59 PM${label ? ` ${label} time` : ''}`;
}
