'use client';

/** The job's places: found by name in our own list, never free text, so every rule by place applies. */
import type { EmployerPlace } from '@autopilot/contracts/employer';
import { Button, Field, Input } from '@autopilot/ui';
import { useState, useTransition } from 'react';
import { findPlacesAction } from '../app/job-actions.js';

type Place = ReturnType<typeof EmployerPlace.parse>;

export const placeName = (p: Place): string =>
  [p.name, p.region?.replace(/^[A-Z]{2}-/, ''), p.country === 'US' ? undefined : p.country]
    .filter((x) => x !== undefined && x !== '')
    .join(', ');

/** The search box and what it found; picking is the caller's. */
function PlaceSearch({ taken, add }: { taken: ReadonlySet<string>; add: (p: Place) => void }) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<readonly Place[]>([]);
  const [note, setNote] = useState('');
  const [searching, startSearch] = useTransition();
  const search = () => {
    startSearch(async () => {
      const r = await findPlacesAction(query);
      setFound(r.items);
      if (r.failed) setNote('The search did not work. Try again in a moment.');
      else setNote(r.items.length > 0 ? '' : 'No place starts with that. Try the city on its own.');
    });
  };
  return (
    <>
      <Field label="Find a city" hint="Type the start of its name.">
        <Input
          value={query}
          maxLength={80}
          autoComplete="off"
          onChange={(e) => {
            setQuery(e.target.value);
          }}
          onKeyDown={(e) => {
            // Enter in this box means search, not save the whole job.
            if (e.key !== 'Enter') return;
            e.preventDefault();
            search();
          }}
        />
      </Field>
      <Button variant="secondary" disabled={searching || query.trim().length < 2} onClick={search}>
        {searching ? 'Searching…' : 'Search'}
      </Button>
      <p role="status">{note}</p>
      <ul>
        {found
          .filter((p) => !taken.has(p.id))
          .map((p) => (
            <li key={p.id}>
              <Button
                variant="secondary"
                onClick={() => {
                  add(p);
                }}
              >
                Add {placeName(p)}
              </Button>
            </li>
          ))}
      </ul>
    </>
  );
}

export function PlacePicker({ initial }: { initial: readonly Place[] }) {
  const [chosen, setChosen] = useState(initial);
  return (
    <fieldset className="ap-stack">
      <legend>Places</legend>
      {chosen.length === 0 ? <p>No place yet.</p> : null}
      <ul>
        {chosen.map((p) => (
          <li key={p.id}>
            <input type="hidden" name="placeIds" value={p.id} />
            {placeName(p)}{' '}
            <Button
              variant="secondary"
              aria-label={`Remove ${placeName(p)}`}
              onClick={() => {
                setChosen(chosen.filter((c) => c.id !== p.id));
              }}
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <PlaceSearch
        taken={new Set(chosen.map((c) => c.id))}
        add={(p) => {
          setChosen([...chosen, p]);
        }}
      />
    </fieldset>
  );
}
