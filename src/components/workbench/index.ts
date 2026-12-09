import './builtinTabs';
import './sidechat/registerSideChatTabs';
import './artifacts/artifactTabs';
import './advisor/registerAdvisorTab';
import './projectTabs';
import '../safari-live/safariTab';
import './file-view/registerFileTab';
import '../goals-board/registerGoalsBoardTab';
export { default as WorkbenchCanvas } from './WorkbenchCanvas';
export { default as WorkbenchLayout } from './WorkbenchLayout';
export { default as WorkbenchToggle } from './WorkbenchToggle';
export {
  closeWorkbenchTab,
  openNewWorkbenchTab,
  openWorkbenchTab,
  replaceWorkbenchTab,
  useWorkbench,
  useWorkbenchAccountSync,
  workbenchStore,
} from './useWorkbench';
export type { UseWorkbench } from './useWorkbench';
export { needsFolderProbe, planChatFileOpen } from './file-view/chatFileOpen';
export { FILE_TAB_FOLDER_EVENT, fileTabFor, type FileTabFolderDetail } from './file-view/fileTabModel';
export {
  getWorkbenchTabKind,
  listWorkbenchTabKinds,
  registerWorkbenchTabKind,
} from './workbenchTabs';
export type {
  WorkbenchRenderContext,
  WorkbenchTab,
  WorkbenchTabInput,
  WorkbenchTabKind,
  WorkbenchTabKindDef,
} from './workbenchTabs';
