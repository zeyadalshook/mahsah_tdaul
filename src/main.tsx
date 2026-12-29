import { createRoot } from 'react-dom/client';
import './index.css';
import { initSentry, Sentry } from './services/sentry';
import { errorLogger } from './services/errorLogger';

// Fallback UI for Sentry Error Boundary in Arabic
function FallbackComponent({ error, resetError }: { error: any; resetError: () => void }) {
  return (
    <div className="min-h-screen bg-[#050b08] text-slate-100 flex items-center justify-center p-6 text-right" dir="rtl">
      <div className="max-w-md w-full bg-slate-900/90 border border-rose-500/30 rounded-2xl p-6 shadow-2xl backdrop-blur-xl">
        <div className="w-12 h-12 rounded-xl bg-rose-500/20 border border-rose-500/40 flex items-center justify-center text-rose-400 mb-4">
          <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
        </div>
        <h2 className="text-xl font-bold text-white mb-2">حدث خطأ غير متوقع</h2>
        <p className="text-slate-300 text-sm mb-4 leading-relaxed">
          تم التقاط هذا الخطأ وتوثيقه بواسطة <strong>Sentry</strong> في الوقت الفعلي. يمكنك إعادة تحميل الصفحة للمتابعة.
        </p>
        <div className="p-3 rounded-lg bg-black/40 border border-slate-800 font-mono text-xs text-rose-400 mb-5 break-all max-h-32 overflow-y-auto">
          {error?.message || 'Unknown Application Error'}
        </div>
        <div className="flex gap-3">
          <button
            onClick={() => window.location.reload()}
            className="flex-1 py-2.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold text-sm transition-colors"
          >
            إعادة تحميل الصفحة
          </button>
          <button
            onClick={resetError}
            className="py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm transition-colors"
          >
            إعادة المحاولة
          </button>
        </div>
      </div>
    </div>
  );
}

const root = createRoot(document.getElementById('root')!);
const pathname = window.location.pathname;
if (pathname === '/' || /^\/(hub|strategies|execution|lab)\/?$/.test(pathname)) {
  const clean = pathname.replace(/\//g, '');
  const initialPillar =
    clean === 'strategies' ? 'strategies' : clean === 'execution' ? 'execution' : clean === 'lab' ? 'lab' : 'command';
  document.title = 'محصة تداول • مركز القيادة المبسّط (V12)';
  void import('./components/v11/CommandHub').then(({ CommandHub }) => {
    root.render(<CommandHub initialPillar={initialPillar} />);
  });
} else if (/^\/classic\/?$/.test(pathname)) {
  initSentry();
  errorLogger.startBackgroundHealthMonitoring();
  void import('./App').then(({ default: App }) => {
    root.render(
      <Sentry.ErrorBoundary fallback={FallbackComponent} showDialog={false}>
        <App />
      </Sentry.ErrorBoundary>
    );
  });
} else if (/^\/v12\/?$/.test(pathname)) {
  document.title = 'تقييم المحرك الهجين V12 Hybrid Champion';
  void import('./components/live/V12Panel').then(({ V12Panel }) => {
    root.render(<main className="mx-auto max-w-6xl px-4 py-8 sm:py-12"><V12Panel /></main>);
  });
} else if (/^\/v11\/?$/.test(pathname)) {
  document.title = 'تقييم V11 All-Weather والسلة الثامنة المعزولة';
  void import('./components/live/V11Panel').then(({ V11Panel }) => {
    root.render(<main className="mx-auto max-w-6xl px-4 py-8 sm:py-12"><V11Panel /></main>);
  });
} else if (/^\/paper\/?$/.test(window.location.pathname)) {
  document.title = 'محفظة التداول الورقي';
  void import('./components/live/PaperMonitor').then(({ PaperMonitor }) => {
    root.render(<main className="mx-auto max-w-6xl px-4 py-8 sm:py-12"><PaperMonitor /></main>);
  });
} else if (/^\/compare\/?$/.test(window.location.pathname)) {
  document.title = 'مقارنة محركي التداول الورقي';
  void import('./components/live/StrategyComparison').then(({ StrategyComparison }) => {
    root.render(<main className="mx-auto max-w-6xl px-4 py-8 sm:py-12"><StrategyComparison /></main>);
  });
} else if (/^\/v10\/?$/.test(window.location.pathname)) {
  document.title = 'تقييم الإصدار العاشر والسلة المعزولة (V10 + Holdout)';
  void import('./components/live/V10Panel').then(({ V10Panel }) => {
    root.render(<main className="mx-auto max-w-6xl px-4 py-8 sm:py-12"><V10Panel /></main>);
  });
} else if (/^\/v9\/?$/.test(window.location.pathname)) {
  document.title = 'تقييم الإصدار التاسع للتداول الورقي';
  void import('./components/live/V9Panel').then(({ V9Panel }) => {
    root.render(<main className="mx-auto max-w-6xl px-4 py-8 sm:py-12"><V9Panel /></main>);
  });
} else if (/^\/v8\/?$/.test(window.location.pathname)) {
  document.title = 'تقييم الإصدار الثامن للتداول الورقي';
  void import('./components/live/V8Panel').then(({ V8Panel }) => {
    root.render(<main className="mx-auto max-w-6xl px-4 py-8 sm:py-12"><V8Panel /></main>);
  });
} else if (/^\/v7\/?$/.test(window.location.pathname)) {
  document.title = 'تقييم الإصدار السابع للتداول الورقي';
  void import('./components/live/V7Panel').then(({ V7Panel }) => {
    root.render(<main className="mx-auto max-w-6xl px-4 py-8 sm:py-12"><V7Panel /></main>);
  });
} else if (/^\/v6\/?$/.test(window.location.pathname)) {
  document.title = 'تقييم الإصدار السادس للتداول الورقي';
  void import('./components/live/V6Panel').then(({ V6Panel }) => {
    root.render(<main className="mx-auto max-w-6xl px-4 py-8 sm:py-12"><V6Panel /></main>);
  });
} else if (/^\/v5\/?$/.test(window.location.pathname)) {
  document.title = 'تقييم الإصدار الخامس للتداول الورقي';
  void import('./components/live/V5Panel').then(({ V5Panel }) => {
    root.render(<main className="mx-auto max-w-6xl px-4 py-8 sm:py-12"><V5Panel /></main>);
  });
} else if (/^\/v4\/?$/.test(window.location.pathname)) {
  document.title = 'تقييم الإصدار الرابع للتداول الورقي';
  void import('./components/live/V4Panel').then(({ V4Panel }) => {
    root.render(<main className="mx-auto max-w-6xl px-4 py-8 sm:py-12"><V4Panel /></main>);
  });
} else if (/^\/v3\/?$/.test(window.location.pathname)) {
  document.title = 'تقييم الإصدار الثالث للتداول الورقي';
  void import('./components/live/V3Panel').then(({ V3Panel }) => {
    root.render(<main className="mx-auto max-w-6xl px-4 py-8 sm:py-12"><V3Panel /></main>);
  });
} else if (/^\/walk-forward\/?$/.test(window.location.pathname)) {
  document.title = 'الاختبار الزمني لمحركات التداول الورقي';
  void import('./components/live/WalkForwardPanel').then(({ WalkForwardPanel }) => {
    root.render(<main className="mx-auto max-w-6xl px-4 py-8 sm:py-12"><WalkForwardPanel /></main>);
  });
} else {
  initSentry();
  errorLogger.startBackgroundHealthMonitoring();
  void import('./App').then(({ default: App }) => {
    root.render(
      <Sentry.ErrorBoundary fallback={FallbackComponent} showDialog={false}>
        <App />
      </Sentry.ErrorBoundary>
    );
  });
}
