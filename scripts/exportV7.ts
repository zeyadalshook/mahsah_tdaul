import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { comparisonRows, fillRows } from '../src/components/live/v7Csv';
import reports from '../src/components/live/v7Results.json';

// Bundle the actual panel so the downloadable file needs no server or network.
const core = reports.find(r => r.scenario === 'core');
if (!core) throw Error('Missing core V7 scenario');
const styles = readdirSync('dist/assets').filter(file => /^index-.*\.css$/.test(file));
if (styles.length !== 1) throw Error('Expected one built index stylesheet');
const css = readFileSync('dist/assets/' + styles[0], 'utf8');
const js = buildSync({
  stdin: {
    contents: `import { createRoot } from 'react-dom/client';
      import { V7Panel } from './src/components/live/V7Panel';
      createRoot(document.getElementById('comparison')).render(<V7Panel />);`,
    loader: 'tsx',
    resolveDir: process.cwd(),
  },
  jsx: 'automatic',
  bundle: true,
  minify: true,
  legalComments: 'eof',
  write: false,
}).outputFiles[0].text;
if (/<\/script/i.test(js) || /<\/style|@import/i.test(css)) throw Error('Cannot inline V7 assets');

const html = `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>نتائج الإصدار السابع للتداول الورقي</title><style>${css}</style><body class="bg-[#050b08] text-slate-100"><main id="comparison" class="mx-auto max-w-6xl px-4 py-8 sm:py-12"></main><script>${js}</script></body></html>\n`;
const folder = 'reports/v7';
mkdirSync(folder, { recursive: true });
writeFileSync(folder + '/v7-report.html', html);
const files = {
  'v7-comparison.csv': comparisonRows(reports),
  'v7-fills.csv': fillRows([core]),
  'v7-all-fills.csv': fillRows(reports),
};
for (const [name, rows] of Object.entries(files)) {
  writeFileSync(folder + '/' + name, rows.join('\n') + '\n');
  console.log(name, rows.length - 1);
}
