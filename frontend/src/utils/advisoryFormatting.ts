export interface ParsedActionParam {
  label: string;
  value: string;
}

export interface ParsedSuggestedAction {
  summaryText: string;
  params: ParsedActionParam[];
}

const PARAM_KEY_META: Record<
  string,
  { label: string; format: (val: unknown) => string }
> = {
  greenExtensionSec: {
    label: 'Green Extension',
    format: (v) => {
      const n = Number(v);
      return Number.isFinite(n) ? `+${n.toFixed(n % 1 === 0 ? 0 : 1)}s` : String(v);
    },
  },
  coordinationOffsetSec: {
    label: 'Coordination Offset',
    format: (v) => {
      const n = Number(v);
      return Number.isFinite(n) ? `${n.toFixed(n % 1 === 0 ? 0 : 1)}s` : String(v);
    },
  },
  demandMultiplier: {
    label: 'Demand Scale',
    format: (v) => {
      const n = Number(v);
      return Number.isFinite(n) ? `${n.toFixed(2)}x` : String(v);
    },
  },
  cycleLengthSec: {
    label: 'Cycle Length',
    format: (v) => {
      const n = Number(v);
      return Number.isFinite(n) ? `${n.toFixed(0)}s` : String(v);
    },
  },
  offsetSec: {
    label: 'Offset',
    format: (v) => {
      const n = Number(v);
      return Number.isFinite(n) ? `${n.toFixed(0)}s` : String(v);
    },
  },
  tspPriorityEnabled: {
    label: 'TSP Priority',
    format: (v) => (v === true || v === 'True' || v === 'true' ? 'Enabled' : 'Standard'),
  },
};

function humanizeParamKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
}

/**
 * Replaces raw NGSI-LD ScenarioRun URNs and verbose locality URN prefixes
 * with concise human-readable run/entity codes.
 */
export function formatScenarioUrnText(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .replace(/Scenario\s+run\s+urn:ngsi-ld:ScenarioRun:[^:\s]+:([A-Za-z0-9-]+)/gi, 'RUN-$1')
    .replace(/scenario\s+run\s+urn:ngsi-ld:ScenarioRun:[^:\s]+:([A-Za-z0-9-]+)/gi, 'RUN-$1')
    .replace(/urn:ngsi-ld:ScenarioRun:[^:\s]+:([A-Za-z0-9-]+)/gi, 'RUN-$1')
    .replace(/urn:ngsi-ld:[A-Za-z0-9_-]+:[^:\s]+:([A-Za-z0-9_-]+)/gi, '$1');
}

/**
 * Parses embedded Python-dict or JSON parameter payloads inside legacy
 * suggestedAction strings and returns crisp prose + structured chips.
 */
export function parseSuggestedAction(raw?: string | null): ParsedSuggestedAction {
  const cleanedBase = formatScenarioUrnText(raw || '').trim();
  if (!cleanedBase) {
    return { summaryText: 'No intervention action specified.', params: [] };
  }

  const dictMatch = cleanedBase.match(/\{[^}]+\}/);
  if (!dictMatch) {
    return { summaryText: cleanedBase, params: [] };
  }

  const rawBlock = dictMatch[0];
  let parsedObj: Record<string, unknown> | null = null;

  try {
    const jsonCandidate = rawBlock
      .replace(/'([^']+)'/g, '"$1"')
      .replace(/\bTrue\b/g, 'true')
      .replace(/\bFalse\b/g, 'false')
      .replace(/\bNone\b/g, 'null');
    const candidate = JSON.parse(jsonCandidate);
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      parsedObj = candidate as Record<string, unknown>;
    }
  } catch {
    parsedObj = null;
  }

  const params: ParsedActionParam[] = [];
  if (parsedObj) {
    for (const [key, val] of Object.entries(parsedObj)) {
      if (val === null || val === undefined) continue;
      const meta = PARAM_KEY_META[key];
      params.push({
        label: meta ? meta.label : humanizeParamKey(key),
        value: meta ? meta.format(val) : String(val),
      });
    }
  }

  let summaryText = cleanedBase
    .replace(/\(\s*\{[^}]+\}\s*\)/g, '')
    .replace(/\{[^}]+\}/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+\./g, '.')
    .trim();

  if (!summaryText) {
    summaryText = 'Review proposed signal timing parameters in Scenario Studio before municipal dispatch.';
  }

  return { summaryText, params };
}

/**
 * Formats long audit trail notes by cleaning raw ScenarioRun URNs and inline dicts.
 */
export function formatAuditNotes(raw?: string | null): string {
  const { summaryText, params } = parseSuggestedAction(raw);
  if (params.length === 0) return summaryText;
  const compact = params.map((p) => `${p.label}: ${p.value}`).join(', ');
  return `${summaryText.replace(/\.$/, '')} (${compact}).`;
}
