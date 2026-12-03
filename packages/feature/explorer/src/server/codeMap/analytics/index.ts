/** Queries derived from the base CodeIndex; no secondary cache. The route
 *  handlers import these; tests import the modules directly. */
export { buildRelated } from './relatedBuilder';
export { findAffected } from './affected';
export type { AffectedResponse } from './affected';
export { buildArchitectureMaps, renderArchitectureMaps } from './architectureMaps';
export type { LayersSpec } from './architectureMaps';
export { computeFingerprints, findClonePairs, groupClonePairs } from './clones';
export type { CloneUnit } from './clones';
export { parseCoverage, mergeFileCoverage, matchCoverageFiles, functionCrap } from './crap';
export type { FileCoverage } from './crap';
