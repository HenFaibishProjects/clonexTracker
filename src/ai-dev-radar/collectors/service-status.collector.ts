import { ServiceStatusSource } from '../configuration/provider-registry';
import { RadarHttpClient } from '../http/radar-http-client';
import { parseJson } from '../mappers/external-text';
import { ServiceStatusMapper } from '../mappers/service-status.mapper';
import { saveServiceStatus } from '../repositories/service-status.repository';
import { SourceCollection, SourceCollector, SourceOutcome } from './source-collector';

export class ServiceStatusCollector implements SourceCollector {
  private readonly mapper = new ServiceStatusMapper();

  constructor(
    private readonly http: RadarHttpClient,
    private readonly source: ServiceStatusSource,
  ) {}

  async collect(collection: SourceCollection): Promise<SourceOutcome> {
    const { state, startedAt, signal, toolId } = collection;
    const response = await this.http.get({
      url: this.source.url,
      allowedHosts: [new URL(this.source.url).host],
      accept: 'application/json',
      signal,
      etag: state.etag,
    });
    if (response.status === 'not_modified') return 'succeeded';

    const current = this.mapper.convert(this.source.components, parseJson(response.body));
    await collection.saveProgress(
      { cursorAt: null, nextPage: null, etag: response.etag },
      (manager) => saveServiceStatus(manager, toolId, current, startedAt),
    );
    return 'succeeded';
  }
}
