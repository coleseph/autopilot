/** The shared native step-up prompt and its context (T-913). One of these sits at the app root. */
import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { Button, DialogPanel, Sheet, Text } from '../../ui';
import type { StepUp } from './controller';
import { STEP_UP_COPY } from './copy';

/** Exported so a screen test can supply its own StepUp. */
export const StepUpContext = createContext<StepUp | null>(null);

export function StepUpProvider({
  stepUp,
  screen,
  openLink,
  children,
}: {
  readonly stepUp: StepUp;
  /** The current route; a prompt opened on another route is cancelled when this changes. */
  readonly screen: string;
  /** Opens the enrolment page in the system browser. */
  readonly openLink: (url: string) => void;
  readonly children: ReactNode;
}) {
  useEffect(() => {
    stepUp.screenChanged(screen);
  }, [stepUp, screen]);
  return (
    <StepUpContext.Provider value={stepUp}>
      {children}
      <StepUpPrompt stepUp={stepUp} openLink={openLink} />
    </StepUpContext.Provider>
  );
}

export function useStepUp(): StepUp {
  const found = useContext(StepUpContext);
  if (found === null) throw new Error('useStepUp needs a StepUpProvider');
  return found;
}

export function StepUpPrompt({
  stepUp,
  openLink,
}: {
  readonly stepUp: StepUp;
  readonly openLink: (url: string) => void;
}) {
  const view = useSyncExternalStore(stepUp.subscribe, stepUp.view, stepUp.view);
  if (view.status === 'idle') return null;
  if (view.status === 'enroll')
    return (
      <Sheet
        visible
        title={STEP_UP_COPY.enrollTitle}
        onClose={stepUp.dismiss}
        closeLabel={STEP_UP_COPY.close}
      >
        <DialogPanel>
          <Text>{view.label}</Text>
          <Text>{STEP_UP_COPY.enrollBody}</Text>
          <Button
            onPress={() => {
              openLink(stepUp.enrollUrl());
            }}
          >
            {STEP_UP_COPY.enrollLink}
          </Button>
        </DialogPanel>
      </Sheet>
    );
  const working = view.status === 'confirming';
  return (
    <Sheet
      visible
      title={STEP_UP_COPY.title}
      onClose={stepUp.dismiss}
      closeLabel={STEP_UP_COPY.cancel}
    >
      <DialogPanel>
        <Text>{view.label}</Text>
        <Text>{working ? STEP_UP_COPY.working : STEP_UP_COPY.intro}</Text>
        {view.status === 'asking' && view.failed ? <Text>{STEP_UP_COPY.failed}</Text> : null}
        <Button disabled={working} onPress={() => void stepUp.confirm()}>
          {STEP_UP_COPY.confirm}
        </Button>
      </DialogPanel>
    </Sheet>
  );
}
