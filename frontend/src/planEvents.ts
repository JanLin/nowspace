/** How the header steers the Plan without owning its state.
 *
 *  The compass means now: PLAN_HOME_EVENT puts the Plan on today, in the Day
 *  view. The Plan tab means the days around now: PLAN_OPEN_EVENT opens the
 *  multi-day view chosen last, Full week until one has been chosen. Both are
 *  window events, like the Plan's other cross-tab requests. */
export const PLAN_HOME_EVENT = "nowspace-plan-home";
export const PLAN_OPEN_EVENT = "nowspace-plan-open";

/** The last multi-day view chosen, so the Plan tab can return to it. */
export const LAST_MULTIDAY_KEY = "nowspace-plan-last-multiday";

/** The Plan says whether it is "home" — today, in the Day view — so the
 *  header can light the compass rather than the Plan tab. detail: boolean. */
export const PLAN_AT_HOME_EVENT = "nowspace-plan-at-home";
