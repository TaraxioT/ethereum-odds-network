// "Bring your agent" in three steps: connect, name, fund. One light line across
// the top of the page: a segment lights cyan once its step is done.

export type Port = 'done' | 'ready' | 'waiting';

export function JackPorts({ ports }: { ports: [Port, Port, Port] }) {
  const names = ['Connect', 'Name', 'Fund'];
  const done = ports.filter((p) => p === 'done').length;
  return (
    <ol className="jack" aria-label={`Three steps: connect, name, fund. ${done} of 3 done.`}>
      {names.map((n, i) => (
        <li key={n} className="jack-port" data-state={ports[i]}>
          <span className="jack-line" aria-hidden="true" />
          <span className="jack-name">
            <span className="num">{i + 1}</span> {n}
          </span>
          <span className="sr-only">{ports[i] === 'done' ? 'done' : ports[i] === 'ready' ? 'next' : 'waiting'}</span>
        </li>
      ))}
    </ol>
  );
}
