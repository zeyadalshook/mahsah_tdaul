import { comparisonRows, fillRows } from '../src/components/live/v9Csv';
import reports from '../src/components/live/v9Results.json';
import { exportRouted } from './exportRouted';

const core = reports.find(r => r.scenario === 'core');
if (!core) throw Error('Missing core V9 scenario');
exportRouted('v9', {
  'v9-comparison.csv': comparisonRows(reports),
  'v9-fills.csv': fillRows([core]),
  'v9-all-fills.csv': fillRows(reports),
});
