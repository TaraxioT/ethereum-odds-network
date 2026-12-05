import { Link, useLocation } from 'react-router';
import { Card } from '../components/Card';
import { IdentityDisc } from '../components/IdentityDisc';

export function NotFound() {
  const loc = useLocation();
  return (
    <article className="acct notfound" data-state="not-found">
      <Card variant="plain" id="not-found" as="article" label="Nothing at this address">
        <div className="notfound-disc" aria-hidden="true">
          <IdentityDisc name="nobody.odds-zzcvgh.eth" kind="person" size={72} state="dark" />
        </div>
        <h1 className="page-title">Nothing here</h1>
        <p className="card-means">
          No page or name lives at <code className="cmd">{loc.pathname}</code>. The line runs off the edge here.
        </p>
        <div className="card-buttons">
          <Link className="btn" to="/" data-action="nav-board" aria-label="Back to the odds">
            Back to the odds
          </Link>
        </div>
      </Card>
    </article>
  );
}
