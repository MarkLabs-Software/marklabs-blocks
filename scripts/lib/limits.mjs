// Deployment limits (Learn plan P3, C8) and the size budget, checked by scripts/build.mjs.

export const MiB = 2 ** 20;
// Cloudflare Pages limits: 25 MiB per file, 20,000 files per deployment. C8 asks for strictly
// fewer files and strictly smaller files than that.
export const MAX_FILE_BYTES = 25 * MiB;
export const MAX_FILES = 20000;
// Budget: upstream bundle 16.5 MiB + chunks/static ~6 MiB + player/editor < 0.2 MiB today.
// 32 MiB leaves room for a patch release; anything bigger is a regression to look at.
export const TOTAL_BUDGET_BYTES = 32 * MiB;

export const mib = n => `${(n / MiB).toFixed(2)} MiB`;

/**
 * @param {Array<{rel: string, size: number}>} files every file of dist/
 * @returns {string[]} problems; empty when the deployment is within limits
 */
export const limitProblems = files => {
    const total = files.reduce((a, f) => a + f.size, 0);
    return [
        ...files.filter(f => f.size >= MAX_FILE_BYTES).map(f => `${f.rel} is ${mib(f.size)} (must be < ${mib(MAX_FILE_BYTES)})`),
        ...(total > TOTAL_BUDGET_BYTES ? [`total ${mib(total)} > budget ${mib(TOTAL_BUDGET_BYTES)}`] : []),
        ...(files.length >= MAX_FILES ? [`${files.length} files (must be < ${MAX_FILES})`] : [])
    ];
};
