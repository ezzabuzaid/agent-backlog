export type DoctorCheckStatus = 'pass' | 'warn' | 'fail';

export interface DoctorCheck {
  detail: string;
  label: string;
  status: DoctorCheckStatus;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  ok: boolean;
}

/** The health of the database file that holds the backlog. */
export interface DatabaseDiagnostics {
  databasePath: string;
  foreignKeyViolationCount: number;
  integrityMessages: string[];
  schemaVersion: number;
  sqliteVersion: string;
}
