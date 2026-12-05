import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { AppShell } from './AppShell';
import { SessionProvider } from './lib/session';
import { BetPage } from './routes/Bet';
import { ComposePage } from './routes/Compose';
import { DesignPage } from './routes/Design';
import { FeedPage } from './routes/Feed';
import { NotFound } from './routes/NotFound';
import { OfferPage } from './routes/Offer';
import { ProfilePage } from './routes/Profile';
import { SignInPage } from './routes/SignIn';
import './styles.css';

const router = createBrowserRouter([
  {
    path: '/',
    Component: AppShell,
    children: [
      { index: true, Component: FeedPage },
      { path: 'bet/:id', Component: BetPage },
      { path: 'offer/:id', Component: OfferPage },
      { path: 'new', Component: ComposePage },
      { path: 'signin', Component: SignInPage },
      { path: 'design', Component: DesignPage },
      { path: ':name', Component: ProfilePage },
      { path: '*', Component: NotFound },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SessionProvider>
      <RouterProvider router={router} />
    </SessionProvider>
  </StrictMode>,
);
