import { parser as createXmlParser } from 'sax';
import { RadarCollectionError } from '../radar-error';

const ITEM_PATH = 'rss/channel/item';

export interface RssItem {
  readonly title: string;
  readonly link: string;
  readonly identifier: string;
  readonly publishedAt: string;
  readonly description: string;
  readonly categories: readonly string[];
}

export function parseRss(body: string): RssItem[] {
  const invalid = (): never => {
    throw new RadarCollectionError('FEED_INVALID');
  };
  const parser = createXmlParser(true);
  const path: string[] = [];
  const items: RssItem[] = [];
  let fields = new Map<string, string>();
  let categories: string[] = [];
  let text = '';

  parser.onerror = invalid;
  parser.ondoctype = invalid;
  parser.onopentag = ({ name }): void => {
    path.push(name);
    text = '';
    if (path.join('/') === ITEM_PATH) {
      fields = new Map();
      categories = [];
    }
  };
  parser.ontext = (value): void => {
    text += value;
  };
  parser.oncdata = (value): void => {
    text += value;
  };
  parser.onclosetag = (name): void => {
    const parentPath = path.slice(0, -1).join('/');
    if (parentPath === ITEM_PATH) {
      if (name === 'category') categories.push(text.trim());
      else fields.set(name, text.trim());
    }
    if (path.join('/') === ITEM_PATH) items.push(createItem(fields, categories));
    path.pop();
    text = '';
  };
  parser.write(body).close();
  return items.length > 0 ? items : invalid();
}

function createItem(fields: ReadonlyMap<string, string>, categories: readonly string[]): RssItem {
  const link = fields.get('link') ?? '';
  return {
    title: fields.get('title') ?? '',
    link,
    identifier: fields.get('guid') || link,
    publishedAt: fields.get('pubDate') ?? '',
    description: fields.get('description') ?? '',
    categories,
  };
}
