import { z } from 'zod';
import { NpmTagsSource } from '../configuration/provider-registry';
import { RadarHttpClient } from '../http/radar-http-client';
import { parseJson } from '../mappers/external-text';
import { RadarCollectionError } from '../radar-error';
import { saveChannelVersions } from '../repositories/channel.repository';
import { SourceCollection, SourceCollector, SourceOutcome } from './source-collector';

const NPM_REGISTRY_HOST = 'registry.npmjs.org';
const MAXIMUM_VERSION_LENGTH = 80;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;

const tagsSchema = z.record(z.string(), z.string());

export class NpmTagsCollector implements SourceCollector {
  constructor(
    private readonly http: RadarHttpClient,
    private readonly source: NpmTagsSource,
  ) {}

  async collect(collection: SourceCollection): Promise<SourceOutcome> {
    const { state, startedAt, signal, toolId } = collection;
    const response = await this.http.get({
      url: `https://${NPM_REGISTRY_HOST}/-/package/${this.source.packageName}/dist-tags`,
      allowedHosts: [NPM_REGISTRY_HOST],
      accept: 'application/json',
      signal,
      etag: state.etag,
    });
    if (response.status === 'not_modified') return 'succeeded';

    const versions = this.readVersions(response.body);
    const missingCount = this.source.channels.length - versions.size;
    if (missingCount > 0) {
      collection.logger.warn(`AI Dev Radar found no valid version for ${missingCount} npm channels of ${toolId}.`);
    }
    await collection.saveProgress(
      { cursorAt: null, nextPage: null, etag: response.etag },
      (manager) => saveChannelVersions(manager, toolId, versions, startedAt),
    );
    return 'succeeded';
  }

  private readVersions(body: string): Map<string, string> {
    const tags = tagsSchema.safeParse(parseJson(body));
    if (!tags.success) throw new RadarCollectionError('RESPONSE_INVALID');
    const versions = new Map<string, string>();
    for (const channel of this.source.channels) {
      const version = tags.data[channel];
      const isValid = version !== undefined && version.length <= MAXIMUM_VERSION_LENGTH && VERSION_PATTERN.test(version);
      if (isValid) versions.set(channel, version);
    }
    if (versions.size === 0) throw new RadarCollectionError('CHANNELS_MISSING');
    return versions;
  }
}
