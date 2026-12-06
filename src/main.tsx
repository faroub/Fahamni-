import { createRoot } from 'react-dom/client';
import 'katex/dist/katex.min.css';
import App from './App.tsx';
import './index.css';
import { ViewErrorBoundary } from './components/ViewErrorBoundary.tsx';

createRoot(document.getElementById('root')!).render(
  <ViewErrorBoundary viewName="root_bootstrap">
    <App />
  </ViewErrorBoundary>
);
