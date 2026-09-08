// Type stubs for ai module
declare module "*/ai/index.js" {
  export const AI_FETCH_TIMEOUT_MS: number;
  export const truncateAiOutput: (text: string) => string;
  export const listModels: Function;
  export const callParentAiService: Function;
  export const callParentAiServiceForReport: Function;
  export const getParentAiServiceConfig: Function;
  export const loadAiGreetingSnapshot: Function;
  export const generateParentAiGreeting: Function;
  export const generateReportCommentary: Function;
  export const previousCompletedReportRange: Function;
  export const runScheduledAiRefresh: Function;
}

// Type stubs for Node.js modules used in tests
declare module "fs" {
  export function readFileSync(path: string, encoding?: string): string;
  export function readdirSync(path: string): string[];
  export function mkdtempSync(prefix: string): string;
  export function rmSync(path: string, options: { recursive?: boolean; force?: boolean }): void;
}
declare module "path" {
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
}
declare module "node:child_process" {
  export function fork(path: string, args: string[], options: object): any;
  export function execFileSync(file: string, args: string[], options: object): string;
}
declare module "node:os" { export function tmpdir(): string; }
declare module "node:process" {
  export const env: Record<string,string | undefined>;
  export const execPath: string;
}
declare var __dirname: string;

// Type stub for node:sqlite
declare module "node:sqlite" {
  export class DatabaseSync {
    constructor(path: string);
    prepare(sql: string): StatementSync;
    exec(sql: string): void;
    close(): void;
  }
  export class StatementSync {
    run(...params: any[]): { changes: number; lastInsertRowId: number | bigint };
    get(...params: any[]): any;
    all(...params: any[]): any[];
    raw(...params: any[]): any[][];
  }
}

// Route handler exports (JS modules without type declarations)
declare module "*/routes/auth.js" {
  export const handleAuthRoutes: Function;
}
declare module "*/routes/admin.js" {
  export const handleAdminRoutes: Function;
}
declare module "*/routes/parent.js" {
  export const handleParentRoutes: Function;
}
declare module "*/routes/child.js" {
  export const handleChildRoutes: Function;
}
declare module "*/routes/shared.js" {
  export const handleSharedRoutes: Function;
}
declare module "*/utils.js" {
  export const json: Function;
  export const ok: Function;
  export const fail: Function;
  export const nowIso: () => string;
  export const id: () => string;
  export const bootstrapPromise: any;
  export const loginAttempts: Map<string, number[]>;
  export const checkLoginRateLimit: (key: string) => void;
  export const validateInput: Function;
  export const hashPassword: (password: string) => Promise<string>;
  export const verifyPassword: Function;
  export const body: Function;
  export const cookie: Function;
  export const actorFromRequest: Function;
  export const requireRole: Function;
  export const ensureAdmin: Function;
  export const timezoneOffsetMinutes: Function;
  export const settingNumber: Function;
  export const recalcAchievements: Function;
  export const notify: Function;
  export const isPrivateUrl: (url: string) => boolean;
  export const updateSetting: Function;
  export const usernameExists: Function;
  export const clampTimezoneOffset: Function;
  export const timezoneLabel: Function;
  export const sessionCookie: (value: string, env: any) => string;
  export const validateHttpsUrl: (value: string, fieldName: string) => string | null;
  export const truncateAiOutput: (text: string) => string;
  export const validateEnum: (value: any, allowed: any[], fieldName: string) => string | null;
}
