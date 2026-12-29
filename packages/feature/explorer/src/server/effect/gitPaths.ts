/**
 * Path coordinates for the git routes.
 *
 * Contract: every path a git route accepts or returns is relative to `cwd`, the
 * project directory — the same coordinates the file tree, the editor and the
 * code map use. A file outside the project is spelled `../…`.
 *
 * git itself does not work that way: `status --porcelain`, `diff --name-status`
 * and `<rev>:<path>` are all relative to the REPOSITORY root, whatever directory
 * they run in. The two only coincide when the project is the repository root, so
 * a project opened at a subdirectory needs the conversions below.
 */
import { posix } from "path"

/** argv that prints `cwd` relative to the repository root ("" at the root). */
export const SHOW_PREFIX_ARGS = ["rev-parse", "--show-prefix"]

/** Only the line ending: a directory name may itself end in a space. */
export const parsePrefix = (stdout: string): string => stdout.replace(/\r?\n$/, "")

/** Repository-root relative → cwd relative. */
export const fromRepoPath = (prefix: string, repoPath: string): string =>
  prefix ? posix.relative(prefix, repoPath) : repoPath

/** cwd relative → repository-root relative. */
export const toRepoPath = (prefix: string, file: string): string =>
  prefix ? posix.join(prefix, file) : file

/** `<rev>:<path>` for a cwd-relative path; `rev` is "" or ":0" for the index. */
export const revPath = (rev: string, file: string): string => `${rev}:./${file}`
