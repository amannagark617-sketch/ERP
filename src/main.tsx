import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import { startPwa } from './install';

startPwa();

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
