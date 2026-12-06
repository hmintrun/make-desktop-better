import React, { Suspense, lazy, useEffect, useState } from 'react';

const DesktopView = lazy(() => import('./views/DesktopView'));
const DockView = lazy(() => import('./views/DockView'));
const IslandView = lazy(() => import('./views/IslandView'));

type AppRoute = 'desktop' | 'island' | 'dock' | 'preview';

function resolveRoute(): AppRoute {
  if (typeof window === 'undefined') return 'desktop';
  const injectedRoute = (window as Window & { __LIQUID_ROUTE__?: string }).__LIQUID_ROUTE__;
  if (
    injectedRoute === 'island' ||
    injectedRoute === 'dock' ||
    injectedRoute === 'preview' ||
    injectedRoute === 'desktop'
  ) {
    return injectedRoute;
  }

  const hash = window.location.hash.toLowerCase();
  const search = new URLSearchParams(window.location.search);

  if (hash.startsWith('#/island') || search.get('mode') === 'island') {
    return 'island';
  }
  if (hash.startsWith('#/dock') || search.get('mode') === 'dock') {
    return 'dock';
  }
  if (hash.startsWith('#/preview') || search.get('preview') === '1') {
    return 'preview';
  }
  return 'desktop';
}

export function App() {
  const [route, setRoute] = useState<AppRoute>(() => resolveRoute());

  useEffect(() => {
    const sync = () => setRoute(resolveRoute());
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);

  if (route === 'island') {
    return (
      <Suspense fallback={null}>
        <IslandView />
      </Suspense>
    );
  }

  if (route === 'dock') {
    return (
      <Suspense fallback={null}>
        <DockView />
      </Suspense>
    );
  }

  if (route === 'preview') {
    return (
      <Suspense fallback={null}>
        <div className="relative w-full h-full overflow-hidden">
          <DesktopView previewMode />
          <div
            className="fixed inset-x-0 bottom-0 z-40 pointer-events-none flex items-end justify-center"
            style={{ height: 112 }}
          >
            <DockView previewMode />
          </div>
        </div>
      </Suspense>
    );
  }

  return (
    <Suspense fallback={null}>
      <DesktopView />
    </Suspense>
  );
}

export default App;
