import { comparisonRows, fillRows } from '../src/components/live/v8Csv';
import reports from '../src/components/live/v8Results.json';
import { exportRouted } from './exportRouted';

const core = reports.find(r => r.scenario === 'core');
if (!core) throw Error('Missing core V8 scenario');
exportRouted('v8', {
  'v8-comparison.csv': comparisonRows(reports),
  'v8-fills.csv': fillRows([core]),
  'v8-all-fills.csv': fillRows(reports),
});
