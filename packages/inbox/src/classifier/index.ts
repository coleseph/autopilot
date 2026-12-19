export { GMAIL_AUTHSERV_ID, isSenderAuthenticated } from './auth.js';
export {
  EmailMessage,
  classifyMessage,
  createGatewayEmailModel,
  type ClassifierOptions,
  type EmailClassification,
  type EmailModel,
  type ModelInput,
  type ModelVerdict,
  type Signal,
} from './classify.js';
export { isAtsDomain, isAtsLookalike, senderDomainOf } from './domains.js';
export { minimizeBody, minimizeSubject } from './minimize.js';
export { THRESHOLDS, decideAction, type EmailAction } from './policy.js';
