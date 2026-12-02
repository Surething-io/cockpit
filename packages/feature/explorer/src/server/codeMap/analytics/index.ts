/** Queries derived from the base CodeIndex; no secondary cache. */
export { buildRelated } from './relatedBuilder';
export type { Relation, RelatedHit, RelatedInput, RelatedResponse } from './relatedBuilder';
export { findAffected, isTestFile } from './affected';
export type {
  AffectedInput,
  AffectedResponse,
  AffectedByInput,
  AffectedTestEntry,
  AffectedStats,
} from './affected';
export { buildArchitectureMaps, renderArchitectureMaps, globToRegExp } from './architectureMaps';
export type { ArchitectureMaps, FnRef, LayersSpec, MapsEntry, MapsInput } from './architectureMaps';
export { computeFingerprints, findClonePairs, groupClonePairs } from './clones';
export type { CloneUnit, ClonePair, CloneGroup, CloneSide, CloneTarget, FingerprintOptions } from './clones';
export { parseCoverage, parseLcov, parseGoCoverProfile, mergeFileCoverage, matchCoverageFiles, functionCrap, crapScore } from './crap';
export type { CoverageReport, FileCoverage, FunctionCrap, CrapTarget, MatchedCoverage } from './crap';
