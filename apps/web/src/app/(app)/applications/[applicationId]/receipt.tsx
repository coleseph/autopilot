import {
  RECEIPT_HEADING,
  RECEIPT_LIST_LABEL,
  RECEIPT_UNAVAILABLE,
  WITHDRAW_INTRO,
  WITHDRAW_NOTE,
  canWithdraw,
  receiptLines,
  type PipelineApplication,
  type Receipt,
} from '@autopilot/app-client/applications';
import { ActionForm, Section } from '@autopilot/ui';
import { withdrawAction } from './actions.js';

/** What the employer received in the app, when they opened it, and taking it back (T-969). */
export function ReceiptSection({
  app,
  receipt,
}: {
  readonly app: PipelineApplication;
  readonly receipt: Receipt | null;
}) {
  return (
    <Section id="receipt" title={RECEIPT_HEADING}>
      {receipt === null ? (
        <p>{RECEIPT_UNAVAILABLE}</p>
      ) : (
        <>
          {receiptLines(receipt).map((line) => (
            <p key={line}>{line}</p>
          ))}
          <ul aria-label={RECEIPT_LIST_LABEL}>
            {receipt.sharedFields.map((label, i) => (
              <li key={`${String(i)}-${label}`}>{label}</li>
            ))}
          </ul>
          {canWithdraw(app.state, receipt) ? (
            <details>
              <summary>Take this application back</summary>
              <p>
                {WITHDRAW_INTRO} {WITHDRAW_NOTE}
              </p>
              <ActionForm
                action={withdrawAction}
                submitLabel="Withdraw application"
                variant="danger"
                pendingText="Withdrawing…"
              >
                <input type="hidden" name="applicationId" value={app.id} />
              </ActionForm>
            </details>
          ) : null}
        </>
      )}
    </Section>
  );
}
