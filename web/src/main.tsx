import { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

// `/` is the landing film, `/app/*` the dashboard. Each is loaded only when visited.
const Landing = lazy(() => import('./landing/Landing'));
const Dashboard = lazy(() => import('./dashboard/App'));

const path = location.pathname.replace(/\/+$/, '') || '/';
if (path.startsWith('/app')) document.title = 'FLOW — App';

createRoot(document.getElementById('root')!).render(
  <Suspense fallback={null}>{path === '/app' || path.startsWith('/app/') ? <Dashboard /> : <Landing />}</Suspense>,
);
