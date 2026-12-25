/**
 * Today action queue, view model (T-511, doc 07 section 2 "Today"). The pure rules live in
 * `@autopilot/app-client/today` (T-905), shared with the phone app; web's `PipelineApplication`
 * fits the input type.
 */
export {
  FOLLOW_UP_AFTER_DAYS,
  SECTION_CAP,
  buildToday,
  daysSince,
  isEmpty,
  type TodayApplication,
  type TodayEntry,
  type TodaySection,
  type TodayView,
} from '@autopilot/app-client/today';
