import React from 'react';
import { ArrowDownToLine } from 'lucide-react';
import { button, color, inactive, pct, signed } from './ReportParts';

export function ScenarioTable({ reports, currentId, target, scenarios, labels, download }: {
  reports: { scenario: string; results: { id: string; total: number; maxDrawdown: number; range: {low: number; high: number} }[] }[];
  currentId: string;
  target: string;
  scenarios: Record<string, string>;
  labels: Record<string, string>;
  download: () => void;
}) {
  const engine = labels[currentId];
  const rows = reports.map(r => ({
    scenario: r.scenario,
    current: r.results.find(x => x.id === currentId)!,
    reference: r.results.find(x => x.id === target)!,
  }));
  const higher = rows.filter(x => x.current.total > x.reference.total).length;
  const lower = rows.filter(x => x.current.maxDrawdown < x.reference.maxDrawdown).length;
  const uncertain = rows.filter(({ reference: { range } }) => range.low <= 0 && range.high >= 0).length;
  const headers = ['السيناريو', 'عائد ' + engine, 'عائد ' + labels[target], 'فرق العائد', 'نطاق الفرق 95%', 'تراجع ' + engine, 'تراجع ' + labels[target]];
  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-bold text-sm">{engine} مقابل {labels[target]} عبر جميع السيناريوهات</h3>
        <button className={button + inactive} onClick={download}>
          <ArrowDownToLine size={16} />تنزيل جميع تنفيذات {engine} CSV
        </button>
      </div>
      <p aria-live="polite" className="leading-6">
        حقق {engine} عائدًا أعلى في {higher} من {rows.length} وتراجعًا أقل في {lower} من {rows.length}.
        شمل نطاق فرق العائد الصفر في {uncertain} من {rows.length}.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-right whitespace-nowrap">
          <thead className="text-slate-400"><tr>{headers.map(h => <th key={h} className="pb-2 pl-3">{h}</th>)}</tr></thead>
          <tbody>{rows.map(({ scenario, current, reference }) => {
            const delta = current.total - reference.total;
            const { low, high } = reference.range;
            return (
              <tr key={scenario} className="border-t border-slate-800">
                <th scope="row" className="py-3 pl-3">{scenarios[scenario]}</th>
                <td className="pl-3"><bdi dir="ltr">{pct(current.total)}</bdi></td>
                <td className="pl-3"><bdi dir="ltr">{pct(reference.total)}</bdi></td>
                <td className={'pl-3 ' + color(delta)}><bdi dir="ltr">{signed(delta)}</bdi></td>
                <td className="pl-3"><bdi dir="ltr">[{signed(low)}, {signed(high)}]</bdi></td>
                <td className={'pl-3 ' + color(reference.maxDrawdown - current.maxDrawdown)}><bdi dir="ltr">{pct(current.maxDrawdown)}</bdi></td>
                <td><bdi dir="ltr">{pct(reference.maxDrawdown)}</bdi></td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      <p className="text-slate-400 leading-6">
        الفروق بالنقاط المئوية. تغطي المجموعات 2022–2025، وتمتد اختبارات 2026 من 1 يناير حتى 25 ديسمبر.
        تتداخل الفترات وتستخدم تجربة التكلفة المضاعفة أسعار المجموعة الأساسية نفسها، لذلك لا تمثل الأعداد احتمالًا للربح.
      </p>
    </div>
  );
}
