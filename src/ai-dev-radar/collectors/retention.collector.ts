import { EntityManager } from 'typeorm';
import { ISSUE_RETENTION_MILLISECONDS, PRERELEASE_RETENTION_MILLISECONDS } from '../configuration/collection-windows';
import { deleteIssuesBefore, deletePrereleasesBefore } from '../repositories/retention.repository';
import { SourceCollection, SourceCollector, SourceOutcome } from './source-collector';

const BATCH_SIZE = 1_000;
const MAXIMUM_BATCHES_PER_RUN = 50;

type DeleteBatch = (manager: EntityManager, before: Date, batchSize: number) => Promise<number>;

export class RetentionCollector implements SourceCollector {
  async collect(collection: SourceCollection): Promise<SourceOutcome> {
    const now = collection.startedAt.getTime();
    const arePrereleasesDone = await this.deleteAll(
      collection, deletePrereleasesBefore, new Date(now - PRERELEASE_RETENTION_MILLISECONDS),
    );
    const areIssuesDone = await this.deleteAll(
      collection, deleteIssuesBefore, new Date(now - ISSUE_RETENTION_MILLISECONDS),
    );
    return arePrereleasesDone && areIssuesDone ? 'succeeded' : 'partial';
  }

  private async deleteAll(collection: SourceCollection, deleteBatch: DeleteBatch, before: Date): Promise<boolean> {
    for (let batch = 0; batch < MAXIMUM_BATCHES_PER_RUN; batch++) {
      let deletedCount = 0;
      await collection.saveProgress({ cursorAt: null, nextPage: null, etag: null }, async (manager) => {
        deletedCount = await deleteBatch(manager, before, BATCH_SIZE);
      });
      if (deletedCount < BATCH_SIZE) return true;
    }
    return false;
  }
}
