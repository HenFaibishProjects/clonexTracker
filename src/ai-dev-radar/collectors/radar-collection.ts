import { parseArgs } from 'node:util';
import { CollectorConfiguration } from '../configuration/collector-configuration';
import { findEnabledTools } from '../configuration/provider-registry';
import { RadarDatabase } from '../database/radar-database';
import { RateLimitGate } from '../http/rate-limit-gate';
import { RadarHttpClient } from '../http/radar-http-client';
import { describeFailure, RadarLogger } from '../radar-logger';
import { SourceStateRepository } from '../repositories/source-state.repository';
import { createCollectionPlan, usesGithub } from './collection-plan';
import { RadarCollectorResult } from './radar-collector';
import { RadarCollectorRunner } from './radar-collector-runner';
import { SourceJob, SourceJobDefinition } from './source-job';

export const EXIT_CODES = { succeeded: 0, incomplete: 1, notStarted: 2 } as const;

export interface CollectionOptions {
  readonly toolId: string | null;
  readonly sourceType: string | null;
  readonly ignoresSchedule: boolean;
}

export function readCollectionOptions(commandArguments: readonly string[]): CollectionOptions | null {
  try {
    const { values } = parseArgs({
      args: [...commandArguments],
      options: {
        tool: { type: 'string' },
        source: { type: 'string' },
        'ignore-schedule': { type: 'boolean', default: false },
      },
    });
    return {
      toolId: values.tool ?? null,
      sourceType: values.source ?? null,
      ignoresSchedule: values['ignore-schedule'] ?? false,
    };
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

export async function runCollection(
  configuration: CollectorConfiguration,
  options: CollectionOptions,
  logger: RadarLogger,
  shutdown: AbortSignal,
): Promise<number> {
  if (configuration.status === 'disabled') {
    logger.log('AI Dev Radar collection is disabled.');
    return EXIT_CODES.succeeded;
  }
  if (configuration.status === 'invalid') {
    logger.error(`AI Dev Radar collection did not start. ${configuration.problems.join(' ')}`);
    return EXIT_CODES.notStarted;
  }

  const database = new RadarDatabase(configuration, logger);
  try {
    await database.connect();
    const dataSource = database.getDataSource();
    if (dataSource === null) return EXIT_CODES.notStarted;

    const states = new SourceStateRepository(dataSource);
    const gate = new RateLimitGate(states, logger);
    await gate.load();
    const token = configuration.github.status === 'token' ? configuration.github.token : null;
    const http = new RadarHttpClient(gate, token);
    const plan = createCollectionPlan(findEnabledTools(), configuration.intervals, http);
    const selected = plan.filter((definition) => isSelected(definition, options));
    if (selected.length === 0) {
      logger.error('AI Dev Radar has no source that matches the requested tool and source.');
      return EXIT_CODES.notStarted;
    }

    const isGithubOff = configuration.github.status === 'missing' && selected.some(usesGithub);
    if (isGithubOff) logger.error('AI_RADAR_GITHUB_TOKEN is missing. GitHub collection is off.');
    const jobs = selected
      .filter((definition) => !isGithubOff || !usesGithub(definition))
      .map((definition) => new SourceJob(definition, states, logger, {
        ignoresSchedule: options.ignoresSchedule, now: Date.now,
      }));
    const results = await new RadarCollectorRunner(logger).runAll(jobs, shutdown);
    logger.log(`AI Dev Radar collection finished: ${summarize(results)}.`);
    const hasFailure = results.some(({ outcome }) => outcome === 'failed' || outcome === 'timed_out');
    return hasFailure || isGithubOff || shutdown.aborted ? EXIT_CODES.incomplete : EXIT_CODES.succeeded;
  } catch (error) {
    logger.error(`AI Dev Radar collection stopped (${describeFailure(error)}).`);
    return EXIT_CODES.incomplete;
  } finally {
    await database.stop();
  }
}

function isSelected(definition: SourceJobDefinition, options: CollectionOptions): boolean {
  return (options.toolId === null || definition.toolId === options.toolId)
    && (options.sourceType === null || definition.sourceType === options.sourceType);
}

function summarize(results: readonly RadarCollectorResult[]): string {
  const counts = new Map<string, number>();
  for (const { outcome } of results) counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  return [...counts].map(([outcome, count]) => `${count} ${outcome}`).join(', ') || 'no jobs';
}
