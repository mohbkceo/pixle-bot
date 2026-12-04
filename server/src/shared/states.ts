import { AppError } from './errors';
import type { JobStatus, SessionStatus } from './types';

/**
 * Explicit, server-side validated state machines.
 * Every status write in the system goes through `assertSessionTransition` / `assertJobTransition`
 * (or uses a conditional update whose filter is derived from these tables).
 */
export const SESSION_TRANSITIONS: Record<SessionStatus, readonly SessionStatus[]> = {
  COLLECTING: ['COLLECTING', 'FINALIZING', 'CANCELLED'],
  FINALIZING: ['ANALYZING', 'FAILED'],
  // ANALYZING -> ANALYZING is allowed for crash recovery (re-run of the analysis step).
  ANALYZING: ['ANALYZING', 'WAITING_FOR_CLARIFICATION', 'QUEUED', 'FAILED'],
  WAITING_FOR_CLARIFICATION: ['ANALYZING', 'CANCELLED', 'FAILED'],
  QUEUED: ['GENERATING', 'COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED'],
  GENERATING: ['COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED'],
  // Terminal-ish states may re-open when an admin retries a failed job or reruns the session.
  COMPLETED: ['GENERATING'],
  PARTIALLY_COMPLETED: ['GENERATING'],
  FAILED: ['GENERATING'],
  CANCELLED: [],
};

export const JOB_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  PENDING: ['PROCESSING', 'CANCELLED'],
  // PROCESSING -> PROCESSING: lease takeover after a worker crash.
  PROCESSING: ['PROCESSING', 'SUCCEEDED', 'FAILED', 'RETRYING'],
  RETRYING: ['PROCESSING', 'FAILED', 'CANCELLED'],
  FAILED: ['RETRYING'],
  SUCCEEDED: [],
  CANCELLED: [],
};

export const TERMINAL_JOB_STATUSES: readonly JobStatus[] = ['SUCCEEDED', 'FAILED', 'CANCELLED'];
export const ACTIVE_SESSION_STATUSES: readonly SessionStatus[] = [
  'COLLECTING',
  'FINALIZING',
  'ANALYZING',
  'WAITING_FOR_CLARIFICATION',
  'QUEUED',
  'GENERATING',
];
export const PROCESSING_SESSION_STATUSES: readonly SessionStatus[] = [
  'FINALIZING',
  'ANALYZING',
  'QUEUED',
  'GENERATING',
];

export function canTransitionSession(from: SessionStatus, to: SessionStatus): boolean {
  return SESSION_TRANSITIONS[from].includes(to);
}

export function canTransitionJob(from: JobStatus, to: JobStatus): boolean {
  return JOB_TRANSITIONS[from].includes(to);
}

/** States from which a session may move to `to` — used to build atomic conditional updates. */
export function sessionSourcesFor(to: SessionStatus): SessionStatus[] {
  return (Object.keys(SESSION_TRANSITIONS) as SessionStatus[]).filter((s) => SESSION_TRANSITIONS[s].includes(to));
}

export function jobSourcesFor(to: JobStatus): JobStatus[] {
  return (Object.keys(JOB_TRANSITIONS) as JobStatus[]).filter((s) => JOB_TRANSITIONS[s].includes(to));
}

export function assertSessionTransition(from: SessionStatus, to: SessionStatus): void {
  if (!canTransitionSession(from, to)) {
    throw new AppError('INVALID_STATE_TRANSITION', `Session cannot move from ${from} to ${to}`);
  }
}

export function assertJobTransition(from: JobStatus, to: JobStatus): void {
  if (!canTransitionJob(from, to)) {
    throw new AppError('INVALID_STATE_TRANSITION', `Job cannot move from ${from} to ${to}`);
  }
}

/**
 * Derive the session's terminal status from its job outcomes.
 * Returns null while any job is still non-terminal.
 */
export function deriveSessionOutcome(
  jobStatuses: readonly JobStatus[],
): 'COMPLETED' | 'PARTIALLY_COMPLETED' | 'FAILED' | null {
  if (jobStatuses.length === 0) return 'FAILED';
  if (jobStatuses.some((s) => !TERMINAL_JOB_STATUSES.includes(s))) return null;
  const ok = jobStatuses.filter((s) => s === 'SUCCEEDED').length;
  if (ok === jobStatuses.length) return 'COMPLETED';
  if (ok > 0) return 'PARTIALLY_COMPLETED';
  return 'FAILED';
}
