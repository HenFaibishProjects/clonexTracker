import { z } from 'zod';
import { RadarCollectionError } from '../radar-error';
import { ServiceStatusRecord } from '../repositories/service-status.repository';
import { cleanText } from './external-text';

const MAXIMUM_DESCRIPTION_LENGTH = 300;
const OPERATIONAL_DESCRIPTION = 'The selected components are operational.';
const ACTIVE_MAINTENANCE_STATES = ['in_progress', 'verifying'];

const SEVERITY_BY_STATUS = ['operational', 'maintenance', 'degraded', 'partial_outage', 'major_outage'] as const;
type RadarServiceStatus = (typeof SEVERITY_BY_STATUS)[number];

const STATUS_BY_COMPONENT_STATUS: ReadonlyMap<string, RadarServiceStatus> = new Map([
  ['operational', 'operational'],
  ['under_maintenance', 'maintenance'],
  ['degraded_performance', 'degraded'],
  ['partial_outage', 'partial_outage'],
  ['major_outage', 'major_outage'],
]);

const componentSchema = z.object({ id: z.string().optional(), name: z.string(), status: z.string() });
const summarySchema = z.object({
  components: z.array(componentSchema),
  scheduled_maintenances: z.array(z.object({
    status: z.string(),
    components: z.array(z.object({ id: z.string().optional() })).nullish(),
  })).nullish(),
});
type StatusSummary = z.infer<typeof summarySchema>;

interface ComponentReading {
  readonly name: string;
  readonly status: RadarServiceStatus;
}

export class ServiceStatusMapper {
  convert(componentNames: readonly string[], value: unknown): ServiceStatusRecord {
    const summary = summarySchema.safeParse(value);
    if (!summary.success) throw new RadarCollectionError('RESPONSE_INVALID');
    const selected = summary.data.components.filter(({ name }) => componentNames.includes(name));
    if (componentNames.some((name) => !selected.some((component) => component.name === name))) {
      throw new RadarCollectionError('COMPONENT_MISSING');
    }

    const maintainedIds = this.findMaintainedIds(summary.data);
    const readings = selected.map(({ id, name, status }): ComponentReading => {
      const reading = STATUS_BY_COMPONENT_STATUS.get(status);
      if (!reading) throw new RadarCollectionError('STATUS_UNKNOWN');
      const isMaintained = id !== undefined && maintainedIds.has(id);
      return { name, status: reading === 'operational' && isMaintained ? 'maintenance' : reading };
    });
    return this.summarize(readings);
  }

  private findMaintainedIds(summary: StatusSummary): ReadonlySet<string> {
    const activeMaintenances = (summary.scheduled_maintenances ?? [])
      .filter(({ status }) => ACTIVE_MAINTENANCE_STATES.includes(status));
    const identifiers = activeMaintenances.flatMap(({ components }) => (components ?? []).map(({ id }) => id));
    return new Set(identifiers.filter((id): id is string => id !== undefined));
  }

  private summarize(readings: readonly ComponentReading[]): ServiceStatusRecord {
    const highestSeverity = Math.max(...readings.map(({ status }) => SEVERITY_BY_STATUS.indexOf(status)));
    const status = SEVERITY_BY_STATUS[highestSeverity];
    if (status === 'operational') return { status, description: OPERATIONAL_DESCRIPTION };
    const affectedNames = readings.filter((reading) => reading.status !== 'operational').map(({ name }) => name);
    return { status, description: cleanText(`Affected: ${affectedNames.join(', ')}`, MAXIMUM_DESCRIPTION_LENGTH) };
  }
}
