import { parser as createXmlParser } from 'sax';

export const STATUS_BY_SEVERITY = [
  'unsupported', 'unknown', 'unreachable', 'operational', 'maintenance',
  'degraded', 'partial_outage', 'outage', 'major_outage',
] as const;
export type Status = typeof STATUS_BY_SEVERITY[number];

export interface Reading {
  status: Status;
  description: string;
}

export type Provider =
  | { id: string; source: string; url: string; parse: (body: unknown) => Reading; maxBytes?: number }
  | { id: string; source: string; unsupportedReason: string };

export class InvalidStatusFeed extends Error {}

export function isConfirmed(status: Status): boolean {
  return STATUS_BY_SEVERITY.indexOf(status) >= STATUS_BY_SEVERITY.indexOf('operational');
}

export function legacyStatus(status: Status, stale = false): string {
  if (stale || status === 'unknown') return 'error';
  if (status === 'maintenance') return 'degraded';
  if (status === 'partial_outage' || status === 'major_outage') return 'outage';
  return status;
}

type JsonObject = Record<string, unknown>;
function object(value: unknown, field: string): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new InvalidStatusFeed(`Invalid ${field} in status feed.`);
  }
  return value as JsonObject;
}

const COMPONENT_STATUSES: ReadonlyMap<unknown, Status> = new Map([
  ['operational', 'operational'], ['degraded_performance', 'degraded'],
  ['partial_outage', 'partial_outage'], ['major_outage', 'major_outage'],
  ['under_maintenance', 'maintenance'],
]);

function worst(readings: Reading[], noIncidents: string): Reading {
  if (!readings.length) return { status: 'operational', description: noIncidents };
  const rank = Math.max(...readings.map(({ status }) => STATUS_BY_SEVERITY.indexOf(status)));
  const status = STATUS_BY_SEVERITY[rank];
  return { status, description: readings.filter(r => r.status === status).map(r => r.description).join(' · ') };
}

function statuspage(select: (name: string) => boolean, required: string[]) {
  return (data: unknown): Reading => {
    const payload = object(data, 'summary');
    const summary = object(payload.status, 'page status');
    if (!['none', 'minor', 'major', 'critical', 'maintenance'].includes(String(summary.indicator))
        || typeof summary.description !== 'string' || !Array.isArray(payload.components)) {
      throw new InvalidStatusFeed('Missing or unrecognized status page summary.');
    }
    const components = payload.components.map(c => object(c, 'component'));
    const selected = components.filter(c => typeof c.name === 'string' && select(c.name));
    if (!selected.length || required.some(name => !selected.some(c => c.name === name))) {
      throw new InvalidStatusFeed('Expected API components are missing from the status page.');
    }

    const readings = selected.map((component): Reading => {
      const status = COMPONENT_STATUSES.get(component.status);
      if (!status) throw new InvalidStatusFeed('Unrecognized API component status.');
      return { status, description: String(component.name) };
    }).filter(r => r.status !== 'operational');

    // Upcoming maintenance is not a current impairment. Active windows can be
    // present in the summary before the component's status has been updated.
    if (payload.scheduled_maintenances !== undefined) {
      if (!Array.isArray(payload.scheduled_maintenances)) {
        throw new InvalidStatusFeed('Invalid maintenance list.');
      }
      for (const value of payload.scheduled_maintenances) {
        const maintenance = object(value, 'maintenance');
        if (!['in_progress', 'verifying'].includes(String(maintenance.status))) continue;
        const affected = Array.isArray(maintenance.components)
          ? maintenance.components.map(c => object(c, 'maintenance component')) : [];
        if (affected.some(a => selected.some(c => a.id === c.id && typeof c.id === 'string'))) {
          readings.push({ status: 'maintenance', description: String(maintenance.name ?? 'Scheduled API maintenance') });
        }
      }
    }
    return worst(readings, 'The selected API components are operational.');
  };
}

export function parseGoogleIncidents(data: unknown): Reading {
  if (!Array.isArray(data)) throw new InvalidStatusFeed('Invalid Google Cloud incident list.');
  const active: Reading[] = [];
  for (const value of data) {
    const incident = object(value, 'Google Cloud incident');
    if (typeof incident.end === 'string' && Number.isFinite(Date.parse(incident.end))) continue;
    if (incident.end !== null && incident.end !== undefined) {
      throw new InvalidStatusFeed('Invalid Google Cloud incident end date.');
    }
    if (typeof incident.begin !== 'string' || !Number.isFinite(Date.parse(incident.begin))
        || !Array.isArray(incident.affected_products) || incident.affected_products.length === 0) {
      throw new InvalidStatusFeed('Google Cloud incident is missing dates or product scope.');
    }
    const products = incident.affected_products.map(p => object(p, 'Google Cloud product'));
    if (products.some(p => typeof p.title !== 'string')) {
      throw new InvalidStatusFeed('Missing Google Cloud product title.');
    }
    if (!products.some(p => /\b(vertex ai|gemini)\b/i.test(String(p.title)))) continue;
    const impact = String(incident.status_impact);
    let status: Status;
    switch (impact) {
      case 'SERVICE_OUTAGE':
        status = incident.severity === 'high' ? 'major_outage' : 'partial_outage';
        break;
      case 'SERVICE_DISRUPTION':
        status = 'degraded';
        break;
      case 'SERVICE_INFORMATION':
        // An informational notice alone doesn't report a service impairment.
        continue;
      default:
        throw new InvalidStatusFeed('Unrecognized Google Cloud incident impact.');
    }
    active.push({
      status,
      description: typeof incident.external_desc === 'string' ? incident.external_desc : 'Active Google Cloud AI incident.',
    });
  }
  return worst(active, 'No active Vertex AI or Gemini incidents in the Google Cloud feed.');
}

interface FeedItem {
  title?: string;
  link?: string;
  description?: string;
  categories: string[];
}

function rss(data: unknown, host: string): FeedItem[] {
  if (typeof data !== 'string') throw new InvalidStatusFeed('Expected an RSS document.');
  const parser = createXmlParser(true);
  const path: string[] = [];
  const items: FeedItem[] = [];
  let item: FeedItem | undefined;
  let text = '';
  let channelLink = '';
  let channelTitle = '';
  let hasChannel = false;
  const invalid = () => { throw new InvalidStatusFeed('Malformed or unexpected RSS document.'); };
  parser.onerror = invalid;
  parser.ondoctype = invalid;
  parser.onopentag = tag => {
    path.push(tag.name);
    text = '';
    if (path.length === 1 && tag.name !== 'rss') invalid();
    if (path.join('/') === 'rss/channel') hasChannel = true;
    if (path.join('/') === 'rss/channel/item') item = { categories: [] };
  };
  parser.ontext = value => { text += value; };
  parser.oncdata = value => { text += value; };
  parser.onclosetag = () => {
    const field = path.join('/');
    const value = text.trim();
    if (field === 'rss/channel/title') channelTitle = value;
    if (field === 'rss/channel/link') channelLink = value;
    if (item && path.length === 4 && path[2] === 'item') {
      switch (path[3]) {
        case 'title': item.title = value; break;
        case 'link': item.link = value; break;
        case 'description': item.description = value; break;
        case 'category': item.categories.push(value.toLowerCase()); break;
      }
    }
    if (field === 'rss/channel/item' && item) {
      if (!item.title || !item.link || !item.description
          || !item.link.startsWith(`https://${host}/`)) invalid();
      items.push(item);
      item = undefined;
    }
    path.pop();
    text = '';
  };
  parser.write(data).close();
  if (!hasChannel || !channelTitle || channelLink.replace(/\/$/, '') !== `https://${host}`) invalid();
  return items;
}

const OPEN_INCIDENT_STATES = ['investigating', 'identified', 'monitoring', 'update', 'in progress', 'verifying', 'scheduled'];
export function parseXaiRss(data: unknown): Reading {
  const active: Reading[] = [];
  for (const item of rss(data, 'status.x.ai')) {
    const path = new URL(item.link!).pathname;
    if (!/^\/api-[\w-]+\//.test(path)) continue;
    const lifecycle = /<h3>\s*Status:\s*([\w ]+)\s*<\/h3>/i.exec(item.description!)?.[1].trim().toLowerCase();
    if (lifecycle === 'resolved') continue;
    if (!lifecycle || !OPEN_INCIDENT_STATES.includes(lifecycle)) {
      throw new InvalidStatusFeed('Unknown xAI incident lifecycle.');
    }
    let status: Status;
    if (item.categories.includes('maintenance')) {
      if (lifecycle === 'scheduled') continue;
      status = 'maintenance';
    } else if (item.categories.includes('outage')) {
      status = /^\/api-global\//.test(path) ? 'major_outage' : 'partial_outage';
    } else if (item.categories.includes('disruption')) {
      status = 'degraded';
    } else if (item.categories.includes('info')) {
      continue;
    } else {
      throw new InvalidStatusFeed('Unknown xAI incident severity.');
    }
    active.push({ status, description: item.title! });
  }
  return worst(active, 'No active xAI API incidents in the published feed.');
}

export function parseDeepSeekRss(data: unknown): Reading {
  const active: Reading[] = [];
  for (const item of rss(data, 'status.deepseek.com')) {
    const lifecycle = /<strong>\s*Status:\s*<\/strong>\s*([\w ]+)/i.exec(item.description!)?.[1].trim().toLowerCase();
    if (lifecycle === 'resolved' || lifecycle === 'completed') continue;
    if (!lifecycle || !OPEN_INCIDENT_STATES.includes(lifecycle)) {
      throw new InvalidStatusFeed('Unknown DeepSeek incident lifecycle.');
    }
    const components = /<strong>\s*Affected components:\s*<\/strong>\s*([^<]+)/i.exec(item.description!)?.[1];
    if (!components) throw new InvalidStatusFeed('DeepSeek incident is missing affected components.');
    if (!/\bAPI\s*Service\b/i.test(components)) continue;
    const title = item.title!;
    let status: Status;
    if (/maintenance/i.test(title)) {
      if (lifecycle === 'scheduled') continue;
      status = 'maintenance';
    } else if (/major outage|complete outage|completely unavailable/i.test(title)) {
      status = 'major_outage';
    } else if (/partial|outage|unavailable/i.test(title)) {
      status = 'partial_outage';
    } else if (/degrad|performance/i.test(title)) {
      status = 'degraded';
    } else {
      throw new InvalidStatusFeed('Unknown DeepSeek incident severity.');
    }
    active.push({ status, description: title });
  }
  return worst(active, 'No active DeepSeek API incidents in the published feed.');
}

const OPENAI_API_COMPONENTS = [
  'Chat Completions', 'Responses', 'Agents', 'Decisions', 'Fine-tuning', 'Embeddings',
  'Images', 'Batch', 'Audio', 'Moderations', 'Realtime', 'Files',
];

export const PROVIDERS: readonly Provider[] = [
  { id: 'openai', source: 'OpenAI API components', url: 'https://status.openai.com/api/v2/summary.json',
    parse: statuspage(name => OPENAI_API_COMPONENTS.includes(name), ['Chat Completions', 'Responses']) },
  { id: 'anthropic', source: 'Claude API component', url: 'https://status.claude.com/api/v2/summary.json',
    parse: statuspage(name => /^Claude API(?:\s*\(|$)/.test(name), []) },
  { id: 'gemini', source: 'Google Cloud incidents (Vertex AI / Gemini)', url: 'https://status.cloud.google.com/incidents.json',
    parse: parseGoogleIncidents, maxBytes: 16 * 1024 * 1024 },
  { id: 'mistral', source: 'Mistral API components', url: 'https://status.mistral.ai/api/v2/summary.json',
    parse: statuspage(name => name.endsWith(' API'), ['Completion API']) },
  { id: 'groq', source: 'GroqCloud API and model components', url: 'https://groqstatus.com/api/v2/summary.json',
    parse: statuspage(name => name !== 'Website', ['API']) },
  { id: 'deepseek', source: 'DeepSeek API incident RSS feed', url: 'https://status.deepseek.com/feed.rss?lang=en',
    parse: parseDeepSeekRss },
  { id: 'perplexity', source: 'Perplexity API component', url: 'https://status.perplexity.com/api/v2/summary.json',
    parse: statuspage(name => name === 'API', ['API']) },
  { id: 'xai', source: 'xAI API incident RSS feed', url: 'https://status.x.ai/feed.xml', parse: parseXaiRss },
  { id: 'cohere', source: 'Cohere API and model components', url: 'https://status.cohere.com/api/v2/summary.json',
    parse: statuspage(name => !['Docs', 'Playground', 'Dashboard', 'Website'].includes(name), ['All Endpoints', 'All Models']) },
];
