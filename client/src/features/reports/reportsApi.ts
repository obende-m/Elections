import { useQuery } from '@tanstack/react-query';
import { apiDownload, apiRequest } from '../../lib/apiClient';
import { electionPath, orgPath } from '../../lib/workspace';

export type ReportType = 'summary' | 'positions' | 'participation' | 'audit';
export type ReportFormat = 'pdf' | 'xlsx' | 'csv';

const FILE_EXTENSIONS: Record<ReportFormat, string> = { pdf: 'pdf', xlsx: 'xlsx', csv: 'csv' };

export const reportsApi = {
  download: (type: ReportType, format: ReportFormat) =>
    apiDownload(electionPath(`/reports/${type}/${format}`), `${type}-report.${FILE_EXTENSIONS[format]}`),
  /** Official results of any election of this organisation (used by the certified records list). */
  downloadOfficialResults: (electionId: string, title: string) =>
    apiDownload(orgPath(`/elections/${electionId}/reports/positions/pdf`), `${title.replace(/[^\w-]+/g, '-').toLowerCase()}-official-results.pdf`),
};

export interface CertifiedResultRecord {
  electionId: string;
  title: string;
  year: number;
  status: string;
  certifiedAt: string;
  /** Null: closed automatically at the scheduled end time. */
  certifiedBy: string | null;
  ballotSecrecy: 'OPEN' | 'SECRET';
  registeredVoters: number;
  ballotsCast: number;
  turnoutPct: number;
  positions: number;
}

export const useCertifiedResults = () =>
  useQuery({ queryKey: ['certified-results'], queryFn: () => apiRequest<{ records: CertifiedResultRecord[] }>(orgPath('/certified-results')) });
