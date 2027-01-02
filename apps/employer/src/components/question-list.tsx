/** The questions as a candidate meets them, read-only, with what a saved profile already answers. */
import type { PreviewQuestion } from '@autopilot/contracts/employer';

type Question = (typeof PreviewQuestion)['_output'];

export function QuestionList({ questions }: { questions: readonly Question[] }) {
  if (questions.length === 0) return <p>There is no question yet.</p>;
  const voluntary = questions.filter((q) => q.group === 'voluntary');
  const row = (q: Question) => (
    <li key={q.key}>
      <strong>{q.label}</strong>
      {q.group === 'voluntary' ? ' (voluntary)' : q.required ? ' (required)' : ' (optional)'}
      {q.help === null ? null : <p>{q.help}</p>}
      {q.options.length === 0 ? null : <p>Choices: {q.options.join(' · ')}</p>}
      {q.group === 'voluntary' ? null : (
        <p>
          {q.mark === 'from_profile'
            ? 'A complete profile answers this, so most candidates type nothing.'
            : 'Candidates are asked this.'}
        </p>
      )}
    </li>
  );
  return (
    <>
      <ol className="ap-stack">{questions.filter((q) => q.group !== 'voluntary').map(row)}</ol>
      {voluntary.length === 0 ? null : (
        <section>
          <h2>Voluntary questions</h2>
          <p>Your team never sees individual answers.</p>
          <ul className="ap-stack">{voluntary.map(row)}</ul>
        </section>
      )}
    </>
  );
}
