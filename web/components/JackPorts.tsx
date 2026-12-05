// The three-port jack-in for "Bring your agent": connect, name, fund. A port
// lights cyan once its step is done; the cable to the next one lights with it.

export type Port = 'done' | 'ready' | 'waiting';

export function JackPorts({ ports }: { ports: [Port, Port, Port] }) {
  const names = ['Connect', 'Name', 'Fund'];
  return (
    <ol className="jack" aria-label="Three steps: connect, name, fund">
      {names.map((n, i) => (
        <li key={n} className="jack-port" data-state={ports[i]}>
          <span className="jack-socket" aria-hidden="true">
            <i />
          </span>
          <span className="jack-name">
            <span className="num">{i + 1}</span> {n}
          </span>
          <span className="visually-hidden">{ports[i] === 'done' ? 'done' : ports[i] === 'ready' ? 'next' : 'waiting'}</span>
        </li>
      ))}
    </ol>
  );
}
