import { Link } from 'react-router';

export function NotFound() {
  return (
    <section className="panel pad" data-state="not-found">
      <h1>Nothing at this address</h1>
      <p className="muted">The line runs off the edge here.</p>
      <Link to="/" data-action="nav-board" aria-label="Back to the board">
        Back to the board
      </Link>
    </section>
  );
}
