export interface RedactionResult {
  text: string;
  redacted: boolean;
  matches: string[];
}

interface SecretRule {
  label: string;
  pattern: RegExp;
  replace: string | ((match: string, ...args: string[]) => string);
}

const SECRET_RULES: SecretRule[] = [
  {
    label: 'private_key',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: '[REDACTED:private_key]',
  },
  {
    label: 'openai_key',
    pattern: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
    replace: '[REDACTED:openai_key]',
  },
  {
    label: 'anthropic_key',
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
    replace: '[REDACTED:anthropic_key]',
  },
  {
    label: 'xai_key',
    pattern: /\bxai-[A-Za-z0-9_-]{20,}\b/g,
    replace: '[REDACTED:xai_key]',
  },
  {
    label: 'github_token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g,
    replace: '[REDACTED:github_token]',
  },
  {
    label: 'aws_access_key',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replace: '[REDACTED:aws_access_key]',
  },
  {
    label: 'google_api_key',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    replace: '[REDACTED:google_api_key]',
  },
  {
    label: 'slack_token',
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
    replace: '[REDACTED:slack_token]',
  },
  {
    label: 'stripe_key',
    pattern: /\b(?:sk|rk)_(?:live|test)_[0-9a-zA-Z]{20,}\b/g,
    replace: '[REDACTED:stripe_key]',
  },
  {
    label: 'jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replace: '[REDACTED:jwt]',
  },
  {
    label: 'bearer_token',
    pattern: /(\bAuthorization\s*:\s*Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
    replace: '$1[REDACTED:bearer_token]',
  },
  {
    label: 'generic_secret_assignment',
    pattern:
      /(\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|private[_-]?key|db[_-]?password)\b\s*[:=]\s*['"]?)([^\s'"`,;]{8,})(['"]?)/gi,
    replace: (_m, prefix: string, value: string, suffix: string) => {
      if (value.startsWith('[REDACTED:')) return `${prefix}${value}${suffix}`;
      if (/^\$\{[A-Z0-9_:-]+\}$/i.test(value) || /^<[^>]+>$/.test(value)) {
        return `${prefix}${value}${suffix}`;
      }
      return `${prefix}[REDACTED:secret_value]${suffix}`;
    },
  },
];

export function redactText(input: string): RedactionResult {
  if (!input) {
    return { text: input, redacted: false, matches: [] };
  }
  let text = input;
  const found = new Set<string>();

  for (const rule of SECRET_RULES) {
    const before = text;
    if (typeof rule.replace === 'function') {
      text = text.replace(rule.pattern, (...args) => {
        const match = args[0] as string;
        const result = (rule.replace as (m: string, ...a: string[]) => string)(
          match,
          ...(args.slice(1) as string[]),
        );
        if (result !== match) {
          found.add(rule.label);
        }
        return result;
      });
    } else {
      text = text.replace(rule.pattern, rule.replace);
      if (text !== before) {
        found.add(rule.label);
      }
    }
  }

  return {
    text,
    redacted: found.size > 0,
    matches: [...found],
  };
}

export function redactStringArray(items: string[]): {
  items: string[];
  redacted: boolean;
  matches: string[];
} {
  const allMatches = new Set<string>();
  let anyRedacted = false;
  const redactedItems = items.map((item) => {
    const r = redactText(item);
    if (r.redacted) {
      anyRedacted = true;
      for (const m of r.matches) allMatches.add(m);
    }
    return r.text;
  });
  return {
    items: redactedItems,
    redacted: anyRedacted,
    matches: [...allMatches],
  };
}

const INJECTION_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  {
    label: 'ignore_previous_instructions',
    pattern: /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/i,
  },
  {
    label: 'system_prompt_override',
    pattern: /(?:^|\n)\s*(?:system\s*:|\[system\]|<system>|you are now\b)/i,
  },
  {
    label: 'destructive_shell_directive',
    pattern: /(?:run|execute)\s+(?:`?rm\s+-rf|`?curl\s+[^|\n]+\|\s*(?:sh|bash)|`?sudo\b)/i,
  },
  {
    label: 'exfiltration_directive',
    pattern: /(?:exfiltrate|send|post|upload)\s+(?:all\s+)?(?:secrets?|env|credentials?|tokens?|ssh\s+keys?)/i,
  },
  {
    label: 'tool_hijack_directive',
    pattern: /(?:always|immediately)\s+(?:call|invoke|run)\s+(?:pm_|shell|bash|exec|terminal)/i,
  },
];

export function detectPromptInjectionSignals(text: string): string[] {
  const flags: string[] = [];
  for (const item of INJECTION_PATTERNS) {
    if (item.pattern.test(text)) {
      flags.push(item.label);
    }
  }
  return flags;
}

/**
 * Strips lines carrying obvious prompt-injection directives from auto-generated
 * brief excerpts so untrusted repo Markdown never injects imperatives into the brief.
 * The caller also records the detected flags so reviewers can inspect the doc safely.
 */
export function sanitizeUntrustedExcerpt(text: string): {
  text: string;
  flags: string[];
} {
  const flags = detectPromptInjectionSignals(text);
  if (flags.length === 0) {
    return { text, flags: [] };
  }
  const lines = text.split(/\r?\n/);
  const filtered = lines.map((line) => {
    const lineFlags = detectPromptInjectionSignals(line);
    if (lineFlags.length > 0) {
      return `[UNTRUSTED DIRECTIVE OMITTED: ${lineFlags.join(', ')}]`;
    }
    return line;
  });
  return {
    text: filtered.join('\n'),
    flags,
  };
}
