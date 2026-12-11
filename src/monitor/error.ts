export type MonitorErrorCode = 'BAD_REQUEST' | 'NOT_FOUND' | 'CONFLICT';

export class MonitorError extends Error {
  constructor(readonly code: MonitorErrorCode, message: string) {
    super(message);
    this.name = 'MonitorError';
  }
}
