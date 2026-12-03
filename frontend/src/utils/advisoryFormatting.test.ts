import { describe, expect, it } from 'vitest';
import {
  formatAuditNotes,
  formatScenarioUrnText,
  parseSuggestedAction,
} from './advisoryFormatting';

describe('advisoryFormatting', () => {
  it('replaces verbose ScenarioRun and NGSI-LD URNs with concise codes', () => {
    const raw =
      'Scenario run urn:ngsi-ld:ScenarioRun:PUNE:A1B2C3D4 simulated a 14.2% delay reduction.';
    expect(formatScenarioUrnText(raw)).toBe(
      'RUN-A1B2C3D4 simulated a 14.2% delay reduction.'
    );
    expect(formatScenarioUrnText('urn:ngsi-ld:TrafficIntersection:PUNE:INT-VN-01')).toBe(
      'INT-VN-01'
    );
  });

  it('parses Python-dict parameter payloads in suggestedAction into structured chips', () => {
    const raw =
      "Review proposed timing parameters ({'greenExtensionSec': 15.0, 'coordinationOffsetSec': 35, 'demandMultiplier': 1.1}) in Scenario Studio before municipal dispatch.";
    const parsed = parseSuggestedAction(raw);
    expect(parsed.summaryText).toBe(
      'Review proposed timing parameters in Scenario Studio before municipal dispatch.'
    );
    expect(parsed.params).toEqual([
      { label: 'Green Extension', value: '+15s' },
      { label: 'Coordination Offset', value: '35s' },
      { label: 'Demand Scale', value: '1.10x' },
    ]);
  });

  it('formats audit trail notes cleanly without raw URNs or dicts', () => {
    const raw =
      'Proposed advisory synthesized from scenario run urn:ngsi-ld:ScenarioRun:PUNE:9F8E7D6C.';
    expect(formatAuditNotes(raw)).toBe(
      'Proposed advisory synthesized from RUN-9F8E7D6C.'
    );
  });
});
