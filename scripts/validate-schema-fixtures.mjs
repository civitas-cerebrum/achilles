#!/usr/bin/env node
// validate-schema-fixtures.mjs
// For each schemas/subagent-returns/<role>.schema.json, checks the files in
// schemas/subagent-returns/fixtures/ by name:
//   <role>-valid.yaml           required; must validate
//   <role>-invalid.yaml         required; must fail
//   <role>-valid-<case>.yaml    optional, any number; each must validate
//   <role>-invalid-<case>.yaml  optional, any number; each must fail
//   handover-valid.yaml / handover-invalid.yaml  the shared envelope (below)
// A file in that dir that matches none of these is itself a failure, so a
// misnamed fixture cannot sit there unexercised (dotfiles are ignored).
// Also validates the standalone schemas' own <name>.fixtures/ dirs,
// schemas/factory-rules.schema.json (the shipped example plus patch
// fixtures) and the schemas/onboarding-status.schema.json fixtures
// under schemas/onboarding-status.fixtures/ (every valid-*.json must
// validate; every invalid-*.json must fail). Exits non-zero on any mismatch.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { parse } from 'yaml';
import { makeAjv } from './lib/ajv.mjs';

const dir = 'schemas/subagent-returns';
const fixturesDir = join(dir, 'fixtures');
const ajv = makeAjv();

const handover = JSON.parse(readFileSync(join(dir, 'handover.schema.json'), 'utf8'));
ajv.addSchema(handover);

const schemaFiles = readdirSync(dir).filter(f => f.endsWith('.schema.json') && f !== 'handover.schema.json');

let failures = 0;
const fixtureNames = readdirSync(fixturesDir).filter(n => !n.startsWith('.')); // dotfiles (.DS_Store) are not fixtures
const claimed = new Set(fixtureNames.filter(n => /^handover-(valid|invalid)\.yaml$/.test(n)));
for (const file of schemaFiles) {
  const role = basename(file, '.schema.json');
  const schema = JSON.parse(readFileSync(join(dir, file), 'utf8'));
  const validate = ajv.compile(schema);

  const validPath = join(fixturesDir, `${role}-valid.yaml`);
  const invalidPath = join(fixturesDir, `${role}-invalid.yaml`);
  claimed.add(`${role}-valid.yaml`).add(`${role}-invalid.yaml`);

  const validData = parse(readFileSync(validPath, 'utf8'));
  if (!validate(validData)) {
    console.error(`FAIL: ${validPath} did not validate against ${file}`);
    console.error(validate.errors);
    failures++;
  } else {
    console.log(`OK:   ${validPath} validates against ${file}`);
  }

  const invalidData = parse(readFileSync(invalidPath, 'utf8'));
  if (validate(invalidData)) {
    console.error(`FAIL: ${invalidPath} unexpectedly validated against ${file}`);
    failures++;
  } else {
    console.log(`OK:   ${invalidPath} correctly fails ${file}`);
  }

  // Further cases for one role: <role>-valid-<case>.yaml must validate, <role>-invalid-<case>.yaml must fail.
  for (const [prefix, expectValid] of [[`${role}-valid-`, true], [`${role}-invalid-`, false]]) {
    for (const extra of fixtureNames.filter(n => n.startsWith(prefix) && n.endsWith('.yaml'))) {
      claimed.add(extra);
      const extraPath = join(fixturesDir, extra);
      const ok = validate(parse(readFileSync(extraPath, 'utf8')));
      if (expectValid && !ok) {
        console.error(`FAIL: ${extraPath} did not validate against ${file}`);
        console.error(validate.errors);
        failures++;
      } else if (!expectValid && ok) {
        console.error(`FAIL: ${extraPath} unexpectedly validated against ${file}`);
        failures++;
      } else {
        console.log(`OK:   ${extraPath} ${expectValid ? 'validates against' : 'correctly fails'} ${file}`);
      }
    }
  }
}

for (const n of fixtureNames.filter(n => !claimed.has(n))) {
  console.error(`FAIL: ${join(fixturesDir, n)} matches no fixture convention (<role>-valid[-<case>].yaml, <role>-invalid[-<case>].yaml, handover-valid.yaml, handover-invalid.yaml for a schema in ${dir})`);
  failures++;
}

// ---------------------------------------------------------------------------
// Handover envelope fixtures
// ---------------------------------------------------------------------------
// The handover envelope is excluded from the role loop above (it is the
// shared $ref target, not a role return), so its fixtures would otherwise
// go unexercised. Compile it directly and assert handover-valid.yaml passes
// while handover-invalid.yaml genuinely fails — the latter is only a real
// negative now that the envelope carries required/minLength/minimum
// constraints (cross-cutting §14).
{
  const validateHandover = ajv.compile(handover);
  const handoverValidPath = join(fixturesDir, 'handover-valid.yaml');
  const handoverInvalidPath = join(fixturesDir, 'handover-invalid.yaml');

  const handoverValid = parse(readFileSync(handoverValidPath, 'utf8'));
  if (!validateHandover(handoverValid)) {
    console.error(`FAIL: ${handoverValidPath} did not validate against handover.schema.json`);
    console.error(validateHandover.errors);
    failures++;
  } else {
    console.log(`OK:   ${handoverValidPath} validates against handover.schema.json`);
  }

  const handoverInvalid = parse(readFileSync(handoverInvalidPath, 'utf8'));
  if (validateHandover(handoverInvalid)) {
    console.error(`FAIL: ${handoverInvalidPath} unexpectedly validated against handover.schema.json`);
    failures++;
  } else {
    console.log(`OK:   ${handoverInvalidPath} correctly fails handover.schema.json`);
  }
}

// ---------------------------------------------------------------------------
// Standalone-schema fixtures (valid-*/invalid-* convention)
// ---------------------------------------------------------------------------
// Each standalone schema lives one directory up and owns a sibling
// <name>.fixtures/ dir. Convention mirrors onboarding-status:
//   valid-*.json   must validate; invalid-*.json must fail.
function validateStandaloneFixtures(schemaPath, fixturesDirPath) {
  if (!existsSync(schemaPath) || !existsSync(fixturesDirPath)) return;
  const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
  const standaloneAjv = makeAjv();
  const validateFn = standaloneAjv.compile(schema);

  for (const f of readdirSync(fixturesDirPath).filter(n => n.endsWith('.json'))) {
    const full = join(fixturesDirPath, f);
    const data = JSON.parse(readFileSync(full, 'utf8'));
    const expectValid = f.startsWith('valid-');
    const ok = validateFn(data);
    if (expectValid && !ok) {
      console.error(`FAIL: ${full} did not validate against ${schemaPath}`);
      console.error(validateFn.errors);
      failures++;
    } else if (!expectValid && ok) {
      console.error(`FAIL: ${full} unexpectedly validated against ${schemaPath}`);
      failures++;
    } else {
      console.log(`OK:   ${full} ${expectValid ? 'validates' : 'correctly fails'} against ${schemaPath}`);
    }
  }
}

validateStandaloneFixtures('schemas/run-summary.schema.json', 'schemas/run-summary.fixtures');
validateStandaloneFixtures('schemas/perf-onboarding-status.schema.json', 'schemas/perf-onboarding-status.fixtures');
validateStandaloneFixtures('schemas/perf-summary.schema.json', 'schemas/perf-summary.fixtures');
validateStandaloneFixtures('schemas/platform-onboarding-status.schema.json', 'schemas/platform-onboarding-status.fixtures');
validateStandaloneFixtures('schemas/self-repair-report.schema.json', 'schemas/self-repair-report.fixtures');
validateStandaloneFixtures('schemas/evidence-video.schema.json', 'schemas/evidence-video.fixtures');
validateStandaloneFixtures('schemas/spec-lint-report.schema.json', 'schemas/spec-lint-report.fixtures');
validateStandaloneFixtures('schemas/compliance-baseline.schema.json', 'schemas/compliance-baseline.fixtures');
validateStandaloneFixtures('schemas/compliance-strict.schema.json', 'schemas/compliance-strict.fixtures');
validateStandaloneFixtures('schemas/refactor-plan.schema.json', 'schemas/refactor-plan.fixtures');
validateStandaloneFixtures('schemas/assertion-record.schema.json', 'schemas/assertion-record.fixtures');
validateStandaloneFixtures('schemas/refactor-suite-state.schema.json', 'schemas/refactor-suite-state.fixtures');
validateStandaloneFixtures('schemas/api-transcript.schema.json', 'schemas/api-transcript.fixtures');

// The factory-rules schema is the per-project rule-file contract (cli/ reads it),
// so it has its own block. Its floors and closed
// rule objects are how a project can add to a rule but not weaken it. The
// shipped example is the valid fixture; each fixture is a patch over it
// (RFC 6902 add/replace/remove): a valid-*.patch.json result must validate,
// any other *.patch.json must fail with expectError, a substring of the Ajv
// error it must produce.
function applyPatch(doc, ops) {
  const out = structuredClone(doc);
  for (const { op, path, value } of ops) {
    const keys = path.split('/').slice(1).map((k) => k.replaceAll('~1', '/').replaceAll('~0', '~'));
    const last = keys.pop();
    const parent = keys.reduce((node, k) => node[k], out);
    if (op === 'remove') Array.isArray(parent) ? parent.splice(Number(last), 1) : delete parent[last];
    else if (op === 'add' && Array.isArray(parent)) parent.splice(last === '-' ? parent.length : Number(last), 0, value);
    else if (op === 'add' || op === 'replace') parent[last] = value;
    else throw new Error(`unsupported patch op: ${op}`);
  }
  return out;
}

{
  const dirPath = 'schemas/factory-rules.fixtures';
  const validateRules = makeAjv().compile(JSON.parse(readFileSync('schemas/factory-rules.schema.json', 'utf8')));
  const exampleFile = 'schemas/factory-rules.example.json';
  const example = JSON.parse(readFileSync(exampleFile, 'utf8'));
  if (validateRules(example)) console.log(`OK:   ${exampleFile} validates against the schema`);
  else { console.error(`FAIL: ${exampleFile} did not validate`); console.error(validateRules.errors); failures++; }

  for (const f of readdirSync(dirPath).filter((n) => n.endsWith('.patch.json'))) {
    const full = join(dirPath, f);
    const { base, patch, expectError } = JSON.parse(readFileSync(full, 'utf8'));
    const doc = applyPatch(JSON.parse(readFileSync(join('schemas', base), 'utf8')), patch);
    if (f.startsWith('valid-')) {
      if (validateRules(doc)) console.log(`OK:   ${full} validates`);
      else { console.error(`FAIL: ${full} did not validate`); console.error(validateRules.errors); failures++; }
      continue;
    }
    if (validateRules(doc)) { console.error(`FAIL: ${full} unexpectedly validated`); failures++; continue; }
    const messages = validateRules.errors.map((e) => `${e.instancePath}: ${e.message}`);
    if (messages.some((m) => m.includes(expectError))) console.log(`OK:   ${full} correctly fails (${expectError})`);
    else { console.error(`FAIL: ${full} failed, but not with "${expectError}"`); console.error(messages); failures++; }
  }
}

// ---------------------------------------------------------------------------
// Onboarding-status ledger fixtures
// ---------------------------------------------------------------------------
// Validates the onboarding-status.schema.json fixtures. Convention:
//   schemas/onboarding-status.fixtures/valid-*.json   must validate
//   schemas/onboarding-status.fixtures/invalid-*.json must fail
const onboardingSchemaPath = 'schemas/onboarding-status.schema.json';
const onboardingFixturesDir = 'schemas/onboarding-status.fixtures';
if (existsSync(onboardingSchemaPath) && existsSync(onboardingFixturesDir)) {
  const onboardingSchema = JSON.parse(readFileSync(onboardingSchemaPath, 'utf8'));
  // Use a fresh Ajv instance — the onboarding-status schema is a
  // standalone document, not a member of the subagent-return collection.
  const ajvOnboarding = makeAjv();
  const validateOnboarding = ajvOnboarding.compile(onboardingSchema);

  for (const f of readdirSync(onboardingFixturesDir).filter(n => n.endsWith('.json'))) {
    const full = join(onboardingFixturesDir, f);
    const data = JSON.parse(readFileSync(full, 'utf8'));
    const expectValid = f.startsWith('valid-');
    const ok = validateOnboarding(data);
    if (expectValid && !ok) {
      console.error(`FAIL: ${full} did not validate against ${onboardingSchemaPath}`);
      console.error(validateOnboarding.errors);
      failures++;
    } else if (!expectValid && ok) {
      console.error(`FAIL: ${full} unexpectedly validated against ${onboardingSchemaPath}`);
      failures++;
    } else {
      console.log(`OK:   ${full} ${expectValid ? 'validates' : 'correctly fails'} against ${onboardingSchemaPath}`);
    }
  }
}

process.exit(failures === 0 ? 0 : 1);
