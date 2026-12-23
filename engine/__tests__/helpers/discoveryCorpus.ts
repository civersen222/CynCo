/**
 * The scripted stand-ins of Proof A for the suite, and the corpus with its oracle: both live in the learning package
 * (`engine/learning/scripted.ts`, `engine/learning/proofCorpus.ts`) and are re-exported here for the tests.
 */
export { makeCorpus, type CorpusOptions, type Family, type Truth } from '../../learning/proofCorpus.js'
export { scriptedAnalyzer, scriptedLabeler } from '../../learning/scripted.js'
