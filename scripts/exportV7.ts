import { comparisonRows, fillRows } from '../src/components/live/v7Csv';
import reports from '../src/components/live/v7Results.json';
import { exportRouted } from './exportRouted';

const core = reports.find(r => r.scenario === 'core');
if (!core) throw Error('Missing core V7 scenario');
exportRouted('v7', {
  'v7-comparison.csv': comparisonRows(reports),
  'v7-fills.csv': fillRows([core]),
  'v7-all-fills.csv': fillRows(reports),
});
