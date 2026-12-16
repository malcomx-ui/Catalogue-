import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {installChunkErrorHandlers} from './utils/lazyWithRetry';

installChunkErrorHandlers();

createRoot(document.getElementById('root')!).render(<App />);
