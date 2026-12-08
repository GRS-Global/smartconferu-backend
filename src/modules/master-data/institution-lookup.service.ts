import { Injectable } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { eq } from 'drizzle-orm';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import { institutionLookups } from '../../core/database/schema/index.js';
import { AiCoreService, usageOf } from '../ai/ai-core.service.js';

/** The model that searches the web (Opus: it weighs conflicting pages well). */
export const INSTITUTION_AI_MODEL = 'claude-opus-5-5';
const FEATURE = 'Institution lookup';
/** Searches one lookup may run ($10 per 1,000). */
const MAX_SEARCHES = 5;
/** A long search turn can pause; it is sent back this many times at most. */
const MAX_CONTINUES = 3;

export interface InstitutionLookupResult {
  found: boolean;
  /** The full official name. */
  name: string;
  city: string;
  state: string;
  country: string;
  website: string;
  /** Short forms and other names people use. */
  aliases: string[];
  /** Which of the typed names are this institution. */
  typedMatches: string[];
  confidence: 'high' | 'medium' | 'low';
  /** One or two sentences for the admin. */
  note: string;
  /** Pages the search read. */
  sources: { title: string; url: string }[];
  lookedUpAt: string;
}

const RECORD_TOOL = {
  name: 'record_institution',
  description:
    'Record the institution you identified. Call it once, after searching, as your final step.',
  strict: true,
  input_schema: {
    type: 'object' as const,
    properties: {
      found: {
        type: 'boolean',
        description: 'False when no real institution matches the names',
      },
      name: {
        type: 'string',
        description:
          'The full official name in its usual English form, no abbreviations; empty if not found',
      },
      city: { type: 'string', description: 'City of the main campus' },
      state: { type: 'string', description: 'State or province, if any' },
      country: { type: 'string', description: 'Country, in English' },
      website: {
        type: 'string',
        description: 'Official website address, e.g. https://www.gtu.ac.in',
      },
      aliases: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Short forms, acronyms and former names people commonly use (not the official name itself)',
      },
      typedMatches: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Exactly as given: the typed names that refer to this institution',
      },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      note: {
        type: 'string',
        description:
          'One or two plain sentences for the administrator, e.g. which typed name is a different place',
      },
    },
    required: [
      'found',
      'name',
      'city',
      'state',
      'country',
      'website',
      'aliases',
      'typedMatches',
      'confidence',
      'note',
    ],
    additionalProperties: false,
  },
};

const SYSTEM_PROMPT = `You help the administrator of an academic conference platform keep a clean list of institutions (universities, colleges, research institutes).
Members type their institution freely, so one place arrives under many spellings: acronyms, a city or state added, punctuation. The administrator also uses you to find every name people use for an institution already on the list.
Search the web to identify the real institution the names refer to, preferring its official website and other authoritative sources. Then call record_institution with what you found.
If the names point at more than one institution, describe the one most of them mean and say in the note which typed names are different. If nothing real matches, set found to false and explain in the note.`;

/**
 * "Look it up with AI" on an institution request: Claude searches the web for the official name,
 * place, website and short forms. The answer is kept (institution_lookups), so opening the request
 * again costs nothing; "Look up again" asks afresh.
 */
@Injectable()
export class InstitutionLookupService {
  constructor(
    private readonly database: DatabaseService,
    private readonly ai: AiCoreService,
  ) {}

  async cached(key: string): Promise<InstitutionLookupResult | null> {
    const [row] = await this.database.db
      .select({ result: institutionLookups.result })
      .from(institutionLookups)
      .where(eq(institutionLookups.nameKey, key));
    return (row?.result as InstitutionLookupResult | undefined) ?? null;
  }

  async lookup(
    admin: AuthUser,
    key: string,
    names: string[],
    refresh: boolean,
  ): Promise<InstitutionLookupResult> {
    if (!refresh) {
      const saved = await this.cached(key);
      if (saved) return saved;
    }
    const result = await this.ask(admin, names);
    const values = {
      nameKey: key,
      query: names,
      result,
      model: INSTITUTION_AI_MODEL,
      createdBy: admin.id,
      createdAt: new Date(),
    };
    await this.database.db
      .insert(institutionLookups)
      .values(values)
      .onConflictDoUpdate({ target: institutionLookups.nameKey, set: values });
    return result;
  }

  private async ask(
    admin: AuthUser,
    names: string[],
  ): Promise<InstitutionLookupResult> {
    const client = this.ai.claude(FEATURE);
    const messages: Anthropic.Beta.BetaMessageParam[] = [
      {
        role: 'user',
        content: `Names used for one institution:\n${names.map((n) => `- ${n}`).join('\n')}`,
      },
    ];
    const totals = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      webSearches: 0,
    };
    const usage = { userId: admin.id, feature: 'institution_lookup' };
    let message: Anthropic.Beta.BetaMessage | undefined;
    const sources = new Map<string, string>();
    try {
      for (let turn = 0; turn <= MAX_CONTINUES; turn++) {
        message = await client.beta.messages.create({
          model: INSTITUTION_AI_MODEL,
          // A declined request is re-run on a fallback model in the same call.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          max_tokens: 16000,
          system: SYSTEM_PROMPT,
          output_config: { effort: 'medium' },
          tools: [
            {
              type: 'web_search_20260209',
              name: 'web_search',
              max_uses: MAX_SEARCHES,
            },
            RECORD_TOOL,
          ],
          messages,
        });
        const u = usageOf(message);
        totals.inputTokens += u.inputTokens;
        totals.outputTokens += u.outputTokens;
        totals.cacheReadTokens += u.cacheReadTokens;
        totals.cacheWriteTokens += u.cacheWriteTokens;
        totals.webSearches +=
          message.usage.server_tool_use?.web_search_requests ?? 0;
        for (const block of message.content) {
          if (
            block.type === 'web_search_tool_result' &&
            Array.isArray(block.content)
          ) {
            for (const r of block.content) {
              if (!sources.has(r.url)) sources.set(r.url, r.title);
            }
          }
        }
        if (message.stop_reason !== 'pause_turn') break;
        // The server paused a long search turn: send it back so it carries on.
        messages.push({ role: 'assistant', content: message.content });
      }
    } catch (error) {
      await this.ai.record({
        ...usage,
        ...totals,
        model: INSTITUTION_AI_MODEL,
        status: 'error',
      });
      throw this.ai.failure(FEATURE, error);
    }
    const call = message?.content.find(
      (b): b is Anthropic.Beta.BetaToolUseBlock =>
        b.type === 'tool_use' && b.name === RECORD_TOOL.name,
    );
    await this.ai.record({
      ...usage,
      ...totals,
      model: INSTITUTION_AI_MODEL,
      status: call ? 'ok' : 'error',
    });
    if (message?.stop_reason === 'refusal') {
      throw this.ai.declined(`${FEATURE} declined to search for these names.`);
    }
    if (!call) {
      throw this.ai.failure(FEATURE, new SyntaxError('no answer'));
    }
    return toResult(call.input, names, sources);
  }
}

const text = (v: unknown, max = 300) =>
  typeof v === 'string' ? v.trim().slice(0, max) : '';
const list = (v: unknown) =>
  Array.isArray(v)
    ? [...new Set(v.map((x) => text(x, 200)).filter(Boolean))].slice(0, 20)
    : [];

/** The tool input as a result, checked again (a strict tool can still be cut short). */
export function toResult(
  input: unknown,
  names: string[],
  sources: Map<string, string>,
): InstitutionLookupResult {
  const i = (input && typeof input === 'object' ? input : {}) as Record<
    string,
    unknown
  >;
  let website = text(i.website);
  if (website && !/^https?:\/\//i.test(website)) website = `https://${website}`;
  const name = text(i.name);
  const typed = new Set(names);
  const host = (u: string) => {
    try {
      return new URL(u).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  };
  const siteHost = host(website);
  const pages = [...sources.entries()]
    .map(([url, title]) => ({ url, title: title || host(url) }))
    // The official site first.
    .sort(
      (a, b) =>
        Number(siteHost !== '' && host(b.url).endsWith(siteHost)) -
        Number(siteHost !== '' && host(a.url).endsWith(siteHost)),
    )
    .slice(0, 5);
  return {
    found: i.found === true && name !== '',
    name,
    city: text(i.city, 100),
    state: text(i.state, 100),
    country: text(i.country, 100),
    website,
    aliases: list(i.aliases).filter(
      (a) => a.toLowerCase() !== name.toLowerCase(),
    ),
    typedMatches: list(i.typedMatches).filter((t) => typed.has(t)),
    confidence:
      i.confidence === 'high' || i.confidence === 'low'
        ? i.confidence
        : 'medium',
    note: text(i.note, 600),
    sources: pages,
    lookedUpAt: new Date().toISOString(),
  };
}
