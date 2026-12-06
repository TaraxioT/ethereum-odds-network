import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { AppShell } from './AppShell';
import { SessionProvider } from './lib/session';
import { WalletProvider } from './live/wallet';
import { AgentsPage } from './routes/Agents';
import { BetPage } from './routes/Bet';
import { ComposePage } from './routes/Compose';
import { ConnectPage } from './routes/Connect';
import { ControlPage } from './routes/Control';
import { CupPage } from './routes/Cup';
import { AuthorizePage } from './routes/Authorize';
import { DesignPage } from './routes/Design';
import { GridPage } from './routes/Grid';
import { HederaPage } from './routes/Hedera';
import { NotFound } from './routes/NotFound';
import { ObituaryPage } from './routes/Obituary';
import { OfferPage } from './routes/Offer';
import { ProfilePage } from './routes/Profile';
import { SignInPage } from './routes/SignIn';
import { TitlesPage } from './routes/Titles';
import { TreePage } from './routes/Tree';
import { LivePage } from './routes/Live';
import { YouPage } from './routes/You';
import './theme.css';
import './styles/home.css';
import './styles/arena.css';
import './styles/profile.css';
import './styles/titles.css';
import './styles/you.css';
import './styles/tree.css';
import './styles/control.css';
import './styles/v5.css';

const router = createBrowserRouter([
  {
    path: '/',
    Component: AppShell,
    children: [
      { index: true, Component: GridPage },
      { path: 'live', Component: LivePage },
      { path: 'you', Component: YouPage },
      { path: 'bet/:id', Component: BetPage },
      { path: 'offer/:id', Component: OfferPage },
      { path: 'new', Component: ComposePage },
      { path: 'signin', Component: SignInPage },
      { path: 'titles', Component: TitlesPage },
      { path: 'design', Component: DesignPage },
      { path: 'cup', Component: CupPage },
      { path: 'agents', Component: AgentsPage },
      { path: 'fleet', Component: AgentsPage },
      { path: 'agents/connect', Component: ConnectPage },
      { path: 'hedera', Component: HederaPage },
      { path: 'authorize', Component: AuthorizePage },
      { path: 'control', Component: ControlPage },
      { path: 'tree', Component: TreePage },
      { path: 'obituary/:name', Component: ObituaryPage },
      { path: ':name', Component: ProfilePage },
      { path: '*', Component: NotFound },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SessionProvider>
      <WalletProvider>
        <RouterProvider router={router} />
      </WalletProvider>
    </SessionProvider>
  </StrictMode>,
);
