/** The types of core.mjs, for the TypeScript that builds and tests the package. */
export declare const RENAMED: Readonly<Record<string, string>>;
export declare const READY: string;
export declare function homeOf(env?: NodeJS.ProcessEnv): string;
export declare function coreDir(version: string, home?: string): string;
export declare function ensureCore(options: { pkg: string; version: string; home?: string; modules?: string; say?: (line: string) => void }): string;
export declare function packageOf(binUrl: string): { pkg: string; name: string; version: string };
