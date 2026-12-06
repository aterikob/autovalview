// Claude-powered card identification (vision) and sold-comp research (web search).
// Runs directly from the browser with the user's own API key, which stays in this browser's storage.
import Anthropic from '@anthropic-ai/sdk';
import type { Card } from './comps';

export interface CardId extends Card {
  is_card: boolean;
  sport: string;
  cert_number: string;
  confidence: 'low' | 'medium' | 'high';
  notes: string;
}

export interface FoundComp { price: number; date: string; title: string; source: string; url: string; grade_match: boolean }
export interface FoundListing { price: number; title: string; source: string; url: string }
export interface CompResearch { comps: FoundComp[]; listings: FoundListing[]; asking_average: number; estimate: number; confidence: 'low' | 'medium' | 'high'; summary: string }

const client = (apiKey: string) => new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });

// Server-side fallback: if the model declines, the API reruns the request on a fallback model.
const FALLBACK = { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const };

const str = { type: 'string' };
const ID_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['is_card', 'year', 'set', 'player', 'number', 'parallel', 'grader', 'grade', 'sport', 'cert_number', 'confidence', 'notes'],
  properties: {
    is_card: { type: 'boolean', description: 'true only if a trading card (raw or slabbed) is clearly visible' },
    year: { ...str, description: 'Product year as printed, e.g. "2018" or "2018-19". Empty if unknown.' },
    set: { ...str, description: 'Manufacturer and product, e.g. "Panini Prizm", "Topps Chrome", "Upper Deck Young Guns".' },
    player: { ...str, description: 'Player name(s), properly capitalized.' },
    number: { ...str, description: 'Card number without "#", e.g. "280" or "RA-LD".' },
    parallel: { ...str, description: 'Parallel/variation/insert and attributes: e.g. "Silver Prizm RC", "Refractor /99", "Auto". Include RC if rookie. Empty if base.' },
    grader: { type: 'string', enum: ['', 'PSA', 'BGS', 'SGC', 'CGC'], description: 'Grading company if slabbed, else empty.' },
    grade: { ...str, description: 'Numeric grade on the slab label, e.g. "10", "9.5". Empty if raw.' },
    sport: { ...str, description: 'Baseball, Basketball, Football, Hockey, Soccer, Pokemon, etc.' },
    cert_number: { ...str, description: 'Slab certification number if readable.' },
    confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
    notes: { ...str, description: 'One short sentence on anything uncertain.' },
  },
};

function imageBlocks(images: string[]): Anthropic.Beta.BetaImageBlockParam[] {
  return images.map((d) => ({
    type: 'image',
    source: { type: 'base64', media_type: 'image/jpeg', data: d.slice(d.indexOf(',') + 1) },
  }));
}

function textOf(msg: Anthropic.Beta.BetaMessage) {
  return msg.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('');
}

export function explainError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return 'Anthropic API key was rejected. Check it in Settings.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'This API key is not allowed to use that feature or model.';
  if (e instanceof Anthropic.RateLimitError) return 'Anthropic rate limit hit. Wait a moment and try again.';
  if (e instanceof Anthropic.BadRequestError) return `Anthropic request error: ${e.message}`;
  if (e instanceof Anthropic.APIError) return `Anthropic API error ${e.status ?? ''}: ${e.message}`;
  return (e as Error)?.message ?? String(e);
}

export async function identifyCard(apiKey: string, model: string, images: string[]): Promise<CardId> {
  const msg = await client(apiKey).beta.messages.create({
    model,
    max_tokens: 4000,
    ...FALLBACK,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: ID_SCHEMA } },
    messages: [{
      role: 'user',
      content: [
        ...imageBlocks(images),
        {
          type: 'text',
          text: `Identify this sports or trading card for a price lookup. ${images.length > 1 ? 'The photos are the front and back of the same card. ' : 'The photo may show the front or the back. '}` +
            'Work out: the brand and product (Topps, Panini, Upper Deck, Bowman, Leaf, etc. plus the set such as Prizm, Chrome, Optic), ' +
            'the player, the variation or parallel (color, refractor, insert name, rookie, auto, serial number), and the card number ' +
            '(usually printed on the back, often in a corner). Read the slab label if graded. Use your knowledge of card designs ' +
            'to fill in the set and parallel when not printed. Photos come from a phone camera and may be angled or have glare: ' +
            'set is_card true whenever any part of a trading card is visible, and give your best reading of each field. ' +
            'If several cards are visible, identify the most prominent one nearest the center.',
        },
      ],
    }],
  });
  if (msg.stop_reason === 'refusal') throw new Error('The model declined to identify this image.');
  return JSON.parse(textOf(msg)) as CardId;
}

const REPORT_TOOL: Anthropic.Beta.BetaTool = {
  name: 'report_comps',
  description: 'Report the sold comparable sales you found and your value estimate. Call exactly once, at the end.',
  strict: true,
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['comps', 'listings', 'asking_average', 'estimate', 'confidence', 'summary'],
    properties: {
      comps: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['price', 'date', 'title', 'source', 'url', 'grade_match'],
          properties: {
            price: { type: 'number', description: 'Sold price in USD (not asking price).' },
            date: { type: 'string', description: 'Sale date YYYY-MM-DD, or empty if unknown.' },
            title: { type: 'string' },
            source: { type: 'string', description: 'eBay, 130point, PWCC/Fanatics Collect, Goldin, PSA APR, Card Ladder, SportsCardsPro, etc.' },
            url: { type: 'string' },
            grade_match: { type: 'boolean', description: 'true if same card, parallel and grade (or raw) as the target.' },
          },
        },
      },
      listings: {
        type: 'array',
        description: 'Current active listings (asking prices) for the same card and grade, up to 8.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['price', 'title', 'source', 'url'],
          properties: { price: { type: 'number' }, title: { type: 'string' }, source: { type: 'string' }, url: { type: 'string' } },
        },
      },
      asking_average: { type: 'number', description: 'Average current asking price in USD for the same card and grade, or 0 if none found.' },
      estimate: { type: 'number', description: 'Fair market value in USD for the exact card and grade. Use 0 only if you found no sales and no listings at all.' },
      confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
      summary: { type: 'string', description: 'One or two sentences on how the estimate was reached.' },
    },
  },
};

const ebaySoldUrl = (q: string) =>
  `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(q)}&_sacat=261328&LH_Sold=1&LH_Complete=1&_sop=13&_ipg=120`;

export async function researchComps(apiKey: string, model: string, query: string, card: Card, signal?: AbortSignal): Promise<CompResearch> {
  try {
    return await runResearch(apiKey, model, query, card, true, signal);
  } catch (e) {
    // Some networks or accounts can't use web fetch; fall back to web search only.
    if (e instanceof Anthropic.BadRequestError && /web_fetch/i.test(e.message)) return runResearch(apiKey, model, query, card, false, signal);
    throw e;
  }
}

async function runResearch(apiKey: string, model: string, query: string, card: Card, useFetch: boolean, signal?: AbortSignal): Promise<CompResearch> {
  const c = client(apiKey);
  const grade = card.grader ? `${card.grader} ${card.grade}` : 'raw (ungraded)';
  const soldQuery = [card.year, card.set, card.player, card.number, card.parallel.replace(/\b(base|insert)\b/gi, ''), card.grader ? `${card.grader} ${card.grade}` : '']
    .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  const today = new Date().toISOString().slice(0, 10);
  const messages: Anthropic.Beta.BetaMessageParam[] = [{
    role: 'user',
    content:
      `Today is ${today}. Find what this sports card has actually SOLD for recently, then estimate its value.\n` +
      `Card: ${query}\nCondition: ${grade}\n\n` +
      (useFetch
        ? `Step 1: fetch this eBay sold-listings page (newest first) and read the sold items with their sold dates and prices:\n${ebaySoldUrl(soldQuery)}\n` +
          'If it returns nothing useful, try a shorter version of the search on the same URL pattern (drop the parallel or the year).\n' +
          'Step 2: use web search for more recent sold data (130point, PSA Auction Prices, Card Ladder, Goldin, Fanatics Collect) only if eBay gave fewer than 5 matching sales.\n'
        : 'Search sold-sales sources (eBay sold listings, 130point, PSA Auction Prices, Card Ladder, Goldin, Fanatics Collect).\n') +
      'Rules: Only count the exact same card: same year, set, card number and parallel/color, and same grade (raw means ungraded only). ' +
      'Sales from the last 90 days matter most; always give the sold date (YYYY-MM-DD) when it is shown. ' +
      'Each comp must be one individual sale; ignore best-offer list prices and lots. Put averages, guide values and asking prices in the summary. ' +
      'If you find no exact sales, include the closest sales with grade_match false. Also collect current asking prices of active listings ' +
      'for the same card and grade and their average. Base the estimate on the most recent matching sales, not older ones. ' +
      'Then call report_comps once with up to 15 comps (newest first), up to 8 listings, and your estimate.',
  }];
  const tools: Anthropic.Beta.BetaToolUnion[] = [{ type: 'web_search_20260318', name: 'web_search', max_uses: 6 }, REPORT_TOOL];
  if (useFetch) tools.unshift({ type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 4 });
  for (let turn = 0; turn < 5; turn++) {
    const msg = await c.beta.messages.create({
      model,
      max_tokens: 16000,
      ...FALLBACK,
      output_config: { effort: 'medium' },
      tools,
      tool_choice: { type: 'auto' },
      messages,
    }, { signal });
    if (msg.stop_reason === 'refusal') throw new Error('The model declined this lookup.');
    const call = msg.content.find((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use' && b.name === 'report_comps');
    if (call) return call.input as CompResearch;
    messages.push({ role: 'assistant', content: msg.content });
    if (msg.stop_reason === 'pause_turn') continue; // long web turn: let it resume
    messages.push({ role: 'user', content: 'Now call report_comps with what you found.' });
  }
  throw new Error('No comps were reported.');
}
