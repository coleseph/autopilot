import { Button, Card, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { loadVoice, type VoiceProfileOut } from '../../../../lib/answers-api.js';
import { failureText, FORMALITY_LABEL, NOTICE_TEXT } from '../../../../lib/answers-view.js';
import { TurnOnAi } from '../../../../components/turn-on-ai.js';
import { getSession } from '../../../../lib/session.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { deleteSamplesAction, saveBannedAction, saveSamplesAction } from '../actions.js';

export const metadata: Metadata = { title: 'Voice' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function Banner({ error, notice }: { error: string | undefined; notice: string | undefined }) {
  if (error !== undefined) return <p role="alert">{failureText(error)}</p>;
  if (notice !== undefined && Object.hasOwn(NOTICE_TEXT, notice))
    return <p role="status">{NOTICE_TEXT[notice]}</p>;
  return null;
}

function Style({ v }: { v: VoiceProfileOut }) {
  const s = v.styleFeatures;
  if (s === null) {
    return <p>No writing style saved. Drafts use a neutral, plain tone.</p>;
  }
  return (
    <>
      <p>
        From {s.sampleCount} {s.sampleCount === 1 ? 'sample' : 'samples'} ({s.wordCount} words)
        {s.reliable ? '' : ', which is a small sample, so drafts lean on a neutral tone'}.
      </p>
      <ul>
        <li>Tone: {FORMALITY_LABEL[s.formality]}</li>
        <li>Average sentence: {Math.round(s.avgSentenceWords)} words</li>
        <li>Contractions: {s.contractionsPer100.toFixed(1)} per 100 words</li>
        <li>Uses em dashes: {s.usesEmDash ? 'yes' : 'no'}</li>
      </ul>
      <form action={deleteSamplesAction}>
        <Button type="submit" variant="danger">
          Remove my writing style
        </Button>
      </form>
    </>
  );
}

/** The writing-sample form, or the prompt to turn AI on when it is off (T-924). */
function SamplesForm({ aiAllowed }: { aiAllowed: boolean }) {
  return aiAllowed ? (
    <form action={saveSamplesAction}>
      <p>
        <label htmlFor="samples">
          Paste one to five samples of your own writing, at least 50 characters each. Separate
          samples with a line containing only ---
        </label>
      </p>
      <textarea id="samples" name="samples" required rows={8} maxLength={101_000} />
      <Button type="submit">Analyse my samples</Button>
    </form>
  ) : (
    <TurnOnAi what="Analysing your writing samples needs AI. Banned phrases below still work." />
  );
}

export default async function VoicePage({ searchParams }: Props) {
  const q = await searchParams;
  const res = await loadVoice(await serverDeps());
  const aiAllowed = (await getSession())?.aiAllowed === true;
  return (
    <>
      <h1>Voice</h1>
      <p>
        How drafts should sound. Writing samples are optional; they are analysed for style and the
        text is not kept. You can also list phrases Autopilot must never use for you.
      </p>
      <Banner error={one(q.error)} notice={one(q.notice)} />
      {!res.ok ? (
        <ErrorState title="Could not load your voice" description={failureText(res.reason)} />
      ) : (
        <>
          <section aria-labelledby="style-heading">
            <h2 id="style-heading">Your writing style</h2>
            <Style v={res.value} />
            <SamplesForm aiAllowed={aiAllowed} />
          </section>
          <section aria-labelledby="banned-heading">
            <h2 id="banned-heading">Phrases to never use</h2>
            <form action={saveBannedAction}>
              <p>
                <label htmlFor="phrases">One phrase per line</label>
              </p>
              <textarea
                id="phrases"
                name="phrases"
                rows={6}
                maxLength={40_000}
                defaultValue={res.value.userBannedPhrases.join('\n')}
              />
              <Button type="submit">Save phrases</Button>
            </form>
            <Card>
              <h3>Always avoided</h3>
              <p>
                Autopilot already avoids these cliches:{' '}
                {res.value.globalBannedPhrases.length === 0
                  ? 'none listed.'
                  : res.value.globalBannedPhrases.join(', ')}
              </p>
            </Card>
          </section>
        </>
      )}
    </>
  );
}
