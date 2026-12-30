// T-965 D11: the employer app reaching candidate contracts and client code.
import { employerRoutes } from '../../../packages/contracts/src/employer';
import { candidateRoutes } from '../../../packages/contracts/src/index';
import { c } from '../../../packages/app-client/src/c';

export const all = [employerRoutes, candidateRoutes, c];
