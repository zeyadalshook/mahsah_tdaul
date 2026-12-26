import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { buildSync } from 'esbuild';

// Bundle the same panel used by the web app. Only versioned snapshots are included.
export function exportRouted(version: 'v7' | 'v8' | 'v9', files: Record<string, string[]>) {
  const panel = version.toUpperCase() + 'Panel';
  const ordinal = version === 'v9' ? 'التاسع' : version === 'v8' ? 'الثامن' : 'السابع';
  const styles = readdirSync('dist/assets').filter(file => /^index-.*\.css$/.test(file));
  if (styles.length !== 1) throw Error('Expected one built index stylesheet');
  const css = readFileSync('dist/assets/' + styles[0], 'utf8');
  const js = buildSync({
    stdin: {
      contents: `import { createRoot } from 'react-dom/client';
        import { ${panel} } from './src/components/live/${panel}';
        import data from './src/components/live/${version}Results.json';
        createRoot(document.getElementById('comparison')).render(<${panel} initialReports={data} />);`,
      loader: 'tsx',
      resolveDir: process.cwd(),
    },
    plugins: [{
      name: 'stub-vite-url',
      setup(build) {
        build.onResolve({ filter: /\?url$/ }, args => ({ path: args.path, namespace: 'stub-url' }));
        build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({ contents: 'export default "";', loader: 'js' }));
      },
    }],
    jsx: 'automatic',
    bundle: true,
    minify: true,
    legalComments: 'eof',
    write: false,
  }).outputFiles[0].text;
  if (/<\/script/i.test(js) || /<\/style|@import/i.test(css)) throw Error('Cannot inline report assets');

  const html = `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>نتائج الإصدار ${ordinal} للتداول الورقي</title><style>${css}</style><body class="bg-[#050b08] text-slate-100"><main id="comparison" class="mx-auto max-w-6xl px-4 py-8 sm:py-12"></main><script>${js}</script></body></html>\n`;
  const folder = 'reports/' + version;
  mkdirSync(folder, { recursive: true });
  writeFileSync(folder + '/' + version + '-report.html', html);
  for (const [name, rows] of Object.entries(files)) {
    writeFileSync(folder + '/' + name, rows.join('\n') + '\n');
    console.log(name, rows.length - 1);
  }
}
