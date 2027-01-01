import { applicationsPressOffer, applicationsSendPress } from './review';
import {
  sendApprovalGet,
  sendApprovalGrant,
  sendApprovalNarrow,
  sendApprovalWithdraw,
} from './send-approval';

/**
 * The routes about sending: the person's standing approval (T-955) and the press of Send for one
 * application (T-1011). Grouped so the route table in index.ts stays short.
 */
export const sendRoutes = {
  'sendApproval.get': sendApprovalGet,
  'sendApproval.grant': sendApprovalGrant,
  'sendApproval.narrow': sendApprovalNarrow,
  'sendApproval.withdraw': sendApprovalWithdraw,
  'applications.pressOffer': applicationsPressOffer,
  'applications.sendPress': applicationsSendPress,
} as const;
