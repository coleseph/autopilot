import { eventBookingRoutes } from './event-bookings';
import { introAnswerRoutes } from './intro-answers';

/** Route groups that are added to the table as one spread, so the table file stays short. */
export const groupedRoutes = { ...eventBookingRoutes, ...introAnswerRoutes };
