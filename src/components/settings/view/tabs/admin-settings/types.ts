export type AdminUserRole = 'admin' | 'user';

export type AdminUserItem = {
  id: number;
  username: string;
  role: AdminUserRole;
  isActive: boolean;
  createdAt: string;
  lastLogin: string | null;
};

export type AdminUsersResponse = {
  success?: boolean;
  users?: AdminUserItem[];
  error?: string;
};

export type AdminProjectItem = {
  projectId: string;
  path: string;
  customProjectName: string | null;
};

export type AdminProjectsResponse = {
  success?: boolean;
  projects?: AdminProjectItem[];
  error?: string;
};

export type AdminCreateUserResponse = {
  success?: boolean;
  user?: { id: number; username: string; role: AdminUserRole };
  error?: string;
};

export type AdminProjectAccessResponse = {
  success?: boolean;
  projectIds?: string[];
  error?: string;
};

/** Admin switches of a teammate in one project (server: team-limits `access`). */
export type ProjectSwitches = {
  deploy: boolean;
  grok: boolean;
  kie: boolean;
  rules: string;
};

/** Switches as the server shows them, with rules coming from other layers. */
export type ProjectSwitchesView = ProjectSwitches & { baseRules: string | null };

export type AdminPermissionsResponse = {
  success?: boolean;
  admin?: boolean;
  permissions?: Record<string, ProjectSwitchesView>;
  error?: string;
};

export type TeamPermissionsProject = ProjectSwitchesView & {
  projectId: string;
  path: string;
  name: string | null;
};

export type TeamPermissionsUser = {
  userId: number;
  username: string;
  projects: TeamPermissionsProject[];
};

export type TeamPermissionsResponse = {
  success?: boolean;
  users?: TeamPermissionsUser[];
  error?: string;
};
