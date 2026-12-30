// T-965 D11: an employer handler importing a candidate service.
import { applications } from '../applications/service';
import { cookies } from '../auth/cookies';

export const h = [applications, cookies];
