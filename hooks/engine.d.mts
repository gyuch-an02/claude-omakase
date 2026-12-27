export interface HookEventContext {
  eventName?: "SessionStart" | "UserPromptSubmit" | "PostToolUse";
  prompt?: string;
  toolName?: string;
  toolInput?: Record<string, unknown>;
  sessionId?: string;
  source?: string;
  now?: number;
  commit?: boolean;
  cooldownHours?: number;
}

export interface HookDecision {
  shouldNudge: boolean;
  type?: "onboarding" | "prune" | "suggest" | "repetition";
  additionalContext?: string;
  skillId?: string;
  /** The branch the evaluation ended in (trace vocabulary, evals/judges/DESIGN.md §12). */
  reason?: string;
}

export function evaluateSessionStart(ctx?: Partial<HookEventContext>): HookDecision;
export function evaluatePromptSubmit(ctx?: Partial<HookEventContext>): HookDecision;
