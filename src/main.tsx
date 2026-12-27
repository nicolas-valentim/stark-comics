import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { loadConversations } from './jarvis/chat';
import { checkAI } from './jarvis/remote';
import { onAccountChange, openAccount } from './cloud/account';
import { startSync, syncSoon } from './cloud/sync';
import { loadLibrary, setViewer } from './lib/library';
import { registerServiceWorker } from './lib/pwa';

onAccountChange((me) => {
  setViewer(me?.id, syncSoon);
  void loadLibrary().then(() => syncSoon(200));
});
void openAccount();
startSync();
void loadLibrary();
void loadConversations();
void checkAI();
void registerServiceWorker();

createRoot(document.getElementById('root')!).render(<App />);
