import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import './integration.css';
import './polish.css';
import { Application } from './StudioApp';
createRoot(document.getElementById('root')!).render(<React.StrictMode><Application/></React.StrictMode>);
