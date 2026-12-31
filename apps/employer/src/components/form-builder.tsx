'use client';

/**
 * The application form's editor (T-968 D2, D3, D7). Library questions come first, because a
 * candidate's saved answers fit them exactly. Saving asks the API what the blocked-question register
 * says about each custom question; a refused one is explained where it stands and nothing is stored.
 */
import type {
  EmployerFormDraft,
  employerQuestionLibrary,
  QuestionFinding,
  ResponseOf,
} from '@autopilot/contracts/employer';
import { Button, Checkbox, Field, Select } from '@autopilot/ui';
import { useEffect, useState, useTransition } from 'react';
import { saveFormAction, type FormSaveResult } from '../app/job-actions.js';
import {
  cleaned,
  customQuestion,
  libraryQuestion,
  moved,
  type Question,
} from '../lib/form-draft.js';
import { ruleText } from '../lib/job-copy.js';
import { QuestionEditor } from './question-editor.js';

export type Library = ResponseOf<typeof employerQuestionLibrary>;

/** What the last save said about one question, and a better library question when there is one. */
function Notes({
  problems,
  finding,
  better,
  onUseLibrary,
}: {
  problems: readonly string[];
  finding: QuestionFinding | undefined;
  better: string | undefined;
  onUseLibrary: () => void;
}) {
  return (
    <>
      {problems.map((t) => (
        <p key={t} role="alert">
          {t}
        </p>
      ))}
      {problems.length === 0 && finding?.verdict === 'flag'
        ? finding.codes.map((c) => (
            <p key={c}>{ruleText(c)} You will be asked for a reason when you publish.</p>
          ))
        : null}
      {better === undefined ? null : (
        <p>
          Candidates may already have an answer saved for “{better}”.{' '}
          <Button variant="secondary" onClick={onUseLibrary}>
            Use that question instead
          </Button>
        </p>
      )}
    </>
  );
}

function AddQuestions({
  library,
  used,
  own,
  add,
}: {
  library: Library;
  used: ReadonlySet<string>;
  own: number;
  add: (q: Question) => void;
}) {
  const free = library.questions.filter((q) => !used.has(q.intent));
  const [intent, setIntent] = useState('');
  const pick = free.some((q) => q.intent === intent) ? intent : (free[0]?.intent ?? '');
  return (
    <section className="ap-stack">
      <h2>Add a question</h2>
      <Field
        label="From our list"
        hint="Candidates have often answered these already, so they finish faster."
      >
        <Select
          value={pick}
          onChange={(e) => {
            setIntent(e.target.value);
          }}
        >
          {free.map((q) => (
            <option key={q.intent} value={q.intent}>
              {q.wording}
            </option>
          ))}
        </Select>
      </Field>
      <div className="ap-cluster">
        <Button
          variant="secondary"
          disabled={pick === '' || used.size >= library.caps.library}
          onClick={() => {
            add(libraryQuestion(pick));
          }}
        >
          Add from our list
        </Button>
        <Button
          variant="secondary"
          disabled={own >= library.caps.custom}
          onClick={() => {
            add(customQuestion('short_text'));
          }}
        >
          Write your own
        </Button>
      </div>
    </section>
  );
}

function VoluntaryBlock({
  library,
  on,
  set,
}: {
  library: Library;
  on: boolean;
  set: (on: boolean) => void;
}) {
  const { intro, questions } = library.voluntaryBlock;
  return (
    <section className="ap-stack">
      <h2>Voluntary questions</h2>
      <Checkbox
        label="Ask the voluntary equal-opportunity questions"
        hint="The wording is fixed. Your team never sees anyone’s answers, only counts of ten or more."
        checked={on}
        onChange={(e) => {
          set(e.target.checked);
        }}
      />
      <details>
        <summary>What candidates see</summary>
        <p>{intro}</p>
        <ul>
          {questions.map((q) => (
            <li key={q.wording}>{q.wording}</li>
          ))}
        </ul>
      </details>
    </section>
  );
}

/** The browser asks before a page with unsaved changes is left. */
function useLeaveWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
    };
  }, [dirty]);
}

interface Start {
  readonly orgId: string;
  readonly jobId: string;
  readonly initial: EmployerFormDraft | null;
  readonly findings: readonly QuestionFinding[];
  readonly library: Library;
}

/** The draft in the browser, whether it is saved, and what the last save answered. */
function useFormDraft({ orgId, jobId, initial, findings, library }: Start) {
  const [draft, setDraft] = useState<EmployerFormDraft>(
    initial ?? { libraryVersion: library.version, questions: [], voluntaryBlock: false },
  );
  const [dirty, setDirty] = useState(false);
  const [result, setResult] = useState<FormSaveResult>({ ok: true, findings });
  const [saving, startSave] = useTransition();
  useLeaveWarning(dirty);
  const edit = (change: Partial<EmployerFormDraft>) => {
    setDraft({ ...draft, ...change });
    setDirty(true);
  };
  const save = () => {
    const sent = cleaned({ ...draft, libraryVersion: library.version });
    startSave(async () => {
      const r = await saveFormAction(orgId, jobId, sent);
      setResult(r.findings === undefined ? { ...r, findings: result.findings ?? [] } : r);
      if (r.ok) setDirty(false);
    });
  };
  return { draft, dirty, result, saving, edit, save };
}

function QuestionRows({
  questions,
  library,
  result,
  set,
}: {
  questions: readonly Question[];
  library: Library;
  result: FormSaveResult;
  set: (questions: Question[]) => void;
}) {
  const wordings = new Map(library.questions.map((q) => [q.intent, q.wording]));
  const used = new Set(questions.flatMap((q) => (q.kind === 'library' ? [q.intent] : [])));
  const replace = (at: number, q: Question) => {
    set(questions.map((old, i) => (i === at ? q : old)));
  };
  return questions.map((q, i) => {
    const finding = result.findings?.find((f) => f.questionId === q.id);
    const lib = q.kind === 'custom' ? finding?.useLibrary : null;
    const problems = (result.issues ?? []).filter((x) => x.questionId === q.id);
    return (
      <QuestionEditor
        key={q.id}
        q={q}
        place={{ n: i + 1, of: questions.length }}
        wording={q.kind === 'library' ? wordings.get(q.intent) : undefined}
        actions={{
          change: (next) => {
            replace(i, next);
          },
          move: (by) => {
            set(moved(questions, i, by));
          },
          remove: () => {
            set(questions.filter((x) => x.id !== q.id));
          },
        }}
        notes={
          <Notes
            problems={problems.map((x) => x.text)}
            finding={finding}
            better={lib == null || used.has(lib) ? undefined : wordings.get(lib)}
            onUseLibrary={() => {
              if (lib != null) replace(i, { ...libraryQuestion(lib), required: q.required });
            }}
          />
        }
      />
    );
  });
}

export function FormBuilder(props: Start) {
  const { library } = props;
  const { draft, dirty, result, saving, edit, save } = useFormDraft(props);
  const { questions } = draft;
  const used = new Set(questions.flatMap((q) => (q.kind === 'library' ? [q.intent] : [])));
  const set = (next: Question[]) => {
    edit({ questions: next });
  };
  return (
    <div className="ap-stack">
      {questions.length === 0 ? <p>No question yet.</p> : null}
      <QuestionRows questions={questions} library={library} result={result} set={set} />
      <AddQuestions
        library={library}
        used={used}
        own={questions.length - used.size}
        add={(q) => {
          set([...questions, q]);
        }}
      />
      <VoluntaryBlock
        library={library}
        on={draft.voluntaryBlock}
        set={(on) => {
          edit({ voluntaryBlock: on });
        }}
      />
      {(result.issues ?? [])
        .filter((g) => g.questionId === undefined)
        .map((g) => (
          <p key={g.text} role="alert">
            {g.text}
          </p>
        ))}
      <div className="ap-form-actions">
        <Button disabled={saving} onClick={save}>
          {saving ? 'Saving…' : 'Save the form'}
        </Button>
        {saving ? null : dirty && result.ok ? (
          <span role="status">You have changes that are not saved.</span>
        ) : result.message === undefined ? null : (
          <span role={result.ok ? 'status' : 'alert'}>{result.message}</span>
        )}
      </div>
    </div>
  );
}
