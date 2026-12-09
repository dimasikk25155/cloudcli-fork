/**
 * «Доска целей»: свои цели и задачи, на виду в шапке Neo3 (мод `modGoalsBoard`).
 * Смонтировано в `server/index.js` (`/api/goals-board`, authenticateToken).
 */
import { createGoalsBoardRouter } from './goals-board.routes.js';
import { getGoalsBoardService } from './goals-board.runtime.js';

export { createGoalsBoardService } from './goals-board.service.js';
export type { GoalsBoardService, GoalsBoardDependencies, GoalsBoardRepo } from './goals-board.service.js';
export { createGoalsBoardRouter } from './goals-board.routes.js';
export { getGoalsBoardService } from './goals-board.runtime.js';

export const goalsBoardRoutes = createGoalsBoardRouter(getGoalsBoardService);
