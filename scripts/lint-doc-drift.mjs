#!/usr/bin/env node
// Fails the publish (prepack) when the human-authored doc surfaces drift from
// the sources they describe. One module per check in scripts/lint/, run in
// order; the process exits non-zero if any check fails.
//
//   1 registry            skills/*/ ↔ the orchestrator's routing (frontmatter name = dir name)
//   2 links               relative links under skills/, docs/, CONTRIBUTING.md resolve
//   5 hook-refs           adapter sources cite resolvable skills/ and schemas/ paths (when claude-code/ exists)
//   6 docs-counts         hand-written counts in docs/*.html ↔ the tree
//   8 opt-in-surfaces     env switches read by the adapter and CLIs ↔ docs/harness/claude-code.md
//  10 agents              agents/*.md ↔ the six roles; tools ↔ the Agents table in docs/harness/claude-code.md
//  11 anchors             every cited §"Heading" exists in the cited file
//  12 role-dispatch-sites role names in prose ↔ the six agents; no dispatch-prefix grammar
//  14 prose               em-dash density per file; banned stock phrases
//  15 test-baseline       TB rule anchors and citations resolve; no skill restates a rule's normative sentence;
//                         every mechanical rule has an achilles-spec-lint rule and fixtures
//  16 since-labels        every "<version>+" label of the Steps API reference names the first published release
//                         of its Steps methods (the shipped surfaces under cli/lib/spec-lint/surfaces/)
//  17 baseline-rule       the baseline-reproduction rule keeps its web and platform how-to, the schema's origin
//                         and restored fields, and the citations from the files that run and report defects
//
// Checks 3, 4, 7, 9 and 13 (hook manifest, role map, mandate ledger, activation
// list, factory manifest) left with the bash hook runtime and the role kernel
// in 0.1.8. Where a surface has not yet converged the lint reports the
// specific drift rather than weakening the check.

import { makeReport } from './lint/util.mjs';
import * as registry from './lint/registry.mjs';
import * as links from './lint/links.mjs';
import * as hookRefs from './lint/hook-refs.mjs';
import * as docsCounts from './lint/docs-counts.mjs';
import * as optInSurfaces from './lint/opt-in-surfaces.mjs';
import * as agents from './lint/agents.mjs';
import * as anchors from './lint/anchors.mjs';
import * as roleDispatchSites from './lint/role-dispatch-sites.mjs';
import * as prose from './lint/prose.mjs';
import * as testBaseline from './lint/test-baseline.mjs';
import * as sinceLabels from './lint/since-labels.mjs';
import * as baselineRule from './lint/baseline-rule.mjs';

const { report, state } = makeReport();
for (const check of [registry, links, hookRefs, docsCounts, optInSurfaces, agents, anchors, roleDispatchSites, prose, testBaseline, sinceLabels, baselineRule]) check.run(report);

if (state.failed) {
  console.error('\nlint-doc-drift: drift detected (see [FAIL] lines above).');
  process.exit(1);
}
console.log('\nlint-doc-drift: all checks passed.');
