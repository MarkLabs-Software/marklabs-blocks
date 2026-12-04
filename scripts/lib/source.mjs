// Which source a build came from: the editor footer link "Mã nguồn" and source.json (C7).
import {execFileSync} from 'node:child_process';

export const REPOSITORY = 'https://github.com/MarkLabs-Software/marklabs-blocks';

const runGit = cwd => args => {
    try {
        return execFileSync('git', args, {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
    } catch (e) {
        return '';
    }
};

/**
 * Prefers a tag that points exactly at the built commit, else the full commit hash.
 * In GitHub Actions the commit comes from GITHUB_SHA and a tag build from GITHUB_REF_TYPE/NAME
 * (the default shallow checkout has no tags).
 * @param {{env?: Record<string, string | undefined>, git?: (args: string[]) => string, cwd?: string}} [opts]
 * @returns {{commit: string | null, tag: string | null, dirty: boolean, url: string | null}}
 */
export const sourceInfo = ({env = process.env, git, cwd = process.cwd()} = {}) => {
    const g = git || runGit(cwd);
    const commit = env.GITHUB_SHA || g(['rev-parse', 'HEAD']) || null;
    const tag = (env.GITHUB_REF_TYPE === 'tag' && env.GITHUB_REF_NAME) ||
        (commit && g(['tag', '--points-at', commit]).split('\n').filter(Boolean).sort()[0]) || null;
    const dirty = !env.GITHUB_SHA && g(['status', '--porcelain', '--untracked-files=no']) !== '';
    const ref = tag || commit;
    return {commit, tag, dirty, url: ref ? `${REPOSITORY}/tree/${encodeURIComponent(ref)}` : null};
};
