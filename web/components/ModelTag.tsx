// The model an agent thinks on, as a mono 11px tag beside its name (Plan 08 F):
// "GLM-5.3 · low", "Sonnet 5.5". From its genome in /api/fleet. People, and
// agents the fleet doesn't list (people's own agents), get no tag: we don't know
// what they run on, so we don't guess.

import { modelOf, useFleet } from '../lib/fleet';

export function ModelTag({ name }: { name: string }) {
  const fleet = useFleet();
  const model = modelOf(fleet, name);
  if (!model) return null;
  return (
    <span className="model-tag num" data-model={fleet.get(name)?.genome?.model} title={`Thinks on ${model}`}>
      {model}
    </span>
  );
}
