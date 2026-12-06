// Builds an eBay listing draft (title, item specifics, description) from the identified card.
import type { Card } from './comps';

export interface Listing { title: string; price: number; specifics: [string, string][]; description: string; condition: string }

export function buildListing(card: Card, sport: string, cert: string, price: number): Listing {
  const rc = /\b(RC|rookie)\b/i.test(card.parallel);
  const auto = /\bauto/i.test(card.parallel);
  const serial = card.parallel.match(/\/\s?(\d+)/)?.[1];
  const parallelText = card.parallel.replace(/\b(RC|rookie|base)\b/gi, '').replace(/\s+/g, ' ').trim();
  const parts = [card.year, card.set, card.player, parallelText, rc ? 'RC' : '', card.number ? `#${card.number}` : '', card.grader ? `${card.grader} ${card.grade}` : ''];
  let title = parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  if (title.length > 80) title = title.slice(0, 80).replace(/\s\S*$/, '');
  const [manufacturer, ...setRest] = card.set.split(' ');
  const specifics: [string, string][] = [
    ['Sport', sport],
    ['Player/Athlete', card.player],
    ['Manufacturer', manufacturer ?? ''],
    ['Set', card.set],
    ['Season', card.year],
    ['Year Manufactured', card.year.slice(0, 4)],
    ['Card Number', card.number],
    ['Parallel/Variety', parallelText],
    ['Features', [rc && 'Rookie', auto && 'Autograph', serial && 'Serial Numbered', parallelText && 'Parallel/Variety'].filter(Boolean).join(', ')],
    ['Autographed', auto ? 'Yes' : 'No'],
    ['Print Run', serial ?? ''],
    ['Graded', card.grader ? 'Yes' : 'No'],
    ['Professional Grader', card.grader],
    ['Grade', card.grade],
    ['Certification Number', cert],
  ].filter(([, v]) => v) as [string, string][];
  void setRest;
  const condition = card.grader ? `Graded - ${card.grader} ${card.grade}` : 'Ungraded';
  const description = [
    title,
    '',
    card.grader ? `Graded ${card.grader} ${card.grade}${cert ? ` (cert #${cert})` : ''}.` : 'Raw, ungraded card. Please review photos for condition.',
    'You will receive the exact card pictured.',
    'Ships securely in a penny sleeve and top loader (or slab sleeve), in a bubble mailer with tracking.',
  ].join('\n');
  return { title, price: Math.round(price * 100) / 100, specifics, description, condition };
}

export const EBAY_SELL_URL = 'https://www.ebay.com/sl/sell';
