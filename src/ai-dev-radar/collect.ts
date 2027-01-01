import { EXIT_CODES, readCollectionOptions, runCollection } from './collectors/radar-collection';
import { readCollectorConfiguration } from './configuration/collector-configuration';
import { RadarCollectionError } from './radar-error';
import { RadarLogger } from './radar-logger';

const consoleLogger: RadarLogger = {
  log: (message) => console.log(message),
  warn: (message) => console.warn(message),
  error: (message) => console.error(message),
};

async function collect(): Promise<void> {
  const options = readCollectionOptions(process.argv.slice(2));
  if (options === null) {
    consoleLogger.error('Usage: collect [--tool <id>] [--source <type>] [--ignore-schedule]');
    process.exitCode = EXIT_CODES.notStarted;
    return;
  }
  const shutdown = new AbortController();
  const stop = (): void => shutdown.abort(new RadarCollectionError('INTERRUPTED'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.exitCode = await runCollection(
    readCollectorConfiguration(process.env), options, consoleLogger, shutdown.signal,
  );
}

void collect();
