// Display-only: never derive a replacement nextRunAt or execute a schedule.
export interface ScheduleDueInput {
  status: string;
  nextRunAt?: string | null;
  runCount: number;
  maxRuns?: number | null;
}

export function scheduledDueDisplay(schedule: ScheduleDueInput, now: number | null) {
  if (schedule.status === 'CANCELLED' || schedule.status === 'COMPLETED') {
    return { iso: null, label: 'No further runs' };
  }
  if (schedule.status === 'PAUSED') return { iso: null, label: 'Paused — not scheduled to run' };
  if (schedule.status !== 'ACTIVE' && schedule.status !== 'PROCESSING') {
    return { iso: null, label: 'Next due unavailable' };
  }
  if (schedule.status === 'ACTIVE' && schedule.maxRuns != null && schedule.runCount >= schedule.maxRuns) {
    return { iso: null, label: 'Run limit reached — refresh status' };
  }
  const timestamp = typeof schedule.nextRunAt === 'string' && schedule.nextRunAt.trim()
    ? Date.parse(schedule.nextRunAt)
    : NaN;
  if (!Number.isFinite(timestamp)) return { iso: null, label: 'Next due unavailable' };
  const iso = new Date(timestamp).toISOString();
  const label = schedule.status === 'PROCESSING'
    ? 'Processing — awaiting confirmation'
    : now !== null && timestamp <= now
      ? 'Due — waiting for scheduler'
      : 'Scheduled — awaiting due time';
  return { iso, label };
}
