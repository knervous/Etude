import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// No StrictMode: the app drives one long-lived audio/MIDI session outside React.
createRoot(document.getElementById('root')!).render(<App />)
