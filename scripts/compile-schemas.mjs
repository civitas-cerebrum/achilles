#!/usr/bin/env node
// compile-schemas.mjs
// Compiles every JSON Schema under schemas/subagent-returns/ via Ajv,
// surfacing any compile-time error. Replaces the prior `ajv-cli compile`
// invocation, which pulled in `fast-json-patch <3.1.1` with a HIGH-severity
// prototype-pollution advisory (GHSA-8gh8-hqwg-xf34). Ajv is configured in
// scripts/lib/ajv.mjs, shared with the fixture script and the runtime validator.

import { readFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { makeAjv } from './lib/ajv.mjs';

const dir = 'schemas/subagent-returns';

const ajv = makeAjv();

// The handover envelope is referenced by every role schema's $ref; add it
// first so subsequent compiles can resolve `$ref: handover.schema.json`.
const handover = JSON.parse(readFileSync(join(dir, 'handover.schema.json'), 'utf8'));
ajv.addSchema(handover);

const schemaFiles = readdirSync(dir).filter(
  (f) => f.endsWith('.schema.json') && f !== 'handover.schema.json',
);

let failures = 0;
for (const file of schemaFiles) {
  const role = basename(file, '.schema.json');
  try {
    const schema = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    ajv.compile(schema);
    console.log(`✓ ${role}`);
  } catch (err) {
    failures += 1;
    console.error(`✗ ${role}: ${err.message}`);
  }
}

// Standalone schemas (live one directory up, outside the subagent-return
// collection). Each gets a fresh Ajv instance — they are independent
// documents with no $ref into the handover envelope.
function compileStandalone(name, schemaPath) {
  try {
    const standaloneAjv = makeAjv();
    const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
    standaloneAjv.compile(schema);
    console.log(`✓ ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`✗ ${name}: ${err.message}`);
  }
}

compileStandalone('onboarding-status', 'schemas/onboarding-status.schema.json');
compileStandalone('run-summary', 'schemas/run-summary.schema.json');
compileStandalone('self-repair-report', 'schemas/self-repair-report.schema.json');
compileStandalone('evidence-video', 'schemas/evidence-video.schema.json');
compileStandalone('platform-onboarding-status', 'schemas/platform-onboarding-status.schema.json');
compileStandalone('spec-lint-report', 'schemas/spec-lint-report.schema.json');
compileStandalone('compliance-baseline', 'schemas/compliance-baseline.schema.json');
compileStandalone('compliance-strict', 'schemas/compliance-strict.schema.json');
compileStandalone('refactor-plan', 'schemas/refactor-plan.schema.json');
compileStandalone('assertion-record', 'schemas/assertion-record.schema.json');
compileStandalone('refactor-suite-state', 'schemas/refactor-suite-state.schema.json');
compileStandalone('api-transcript', 'schemas/api-transcript.schema.json');

if (failures > 0) {
  console.error(`\n${failures} schema(s) failed to compile.`);
  process.exit(1);
}
