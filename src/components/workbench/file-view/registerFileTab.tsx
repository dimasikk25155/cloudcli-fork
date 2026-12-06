/**
 * Вид вкладки `file`: файл из чата на рабочем столе. Открывается только кликом
 * по пути (в меню «+» его нет). Импортируется один раз из `workbench/index.ts`.
 */
import React from 'react';
import { FileText } from 'lucide-react';

import { registerWorkbenchTabKind } from '../workbenchTabs';

import FileTabView from './FileTabView';

registerWorkbenchTabKind('file', {
  defaultTitle: 'Файл',
  icon: <FileText className="h-3.5 w-3.5" aria-hidden />,
  inMenu: false,
  render: (tab, context) => <FileTabView tab={tab} context={context} />,
});
