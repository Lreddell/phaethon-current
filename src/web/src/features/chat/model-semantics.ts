/**
 * Plain-English model semantics for non-technical users while preserving exact,
 * recognizable model names for developers. Shared across ModelPicker, ModelChooser,
 * and catalog display.
 */

export type ModelBadge = "Best" | "Reasoning" | "Balanced" | "Fast" | "Default";

export type ModelSemantics = {
  /** Clean, human-readable model name that stays faithful to the real model. */
  title: string;
  /** Short semantic pill shown on the right of a model row, if helpful. */
  badge: ModelBadge | null;
  /** Concise plain-English hint of what this model is good for. */
  summary: string | null;
  /** Extra keywords searchable in the model picker (e.g. "math code fast"). */
  keywords: string;
};

/** Cleans raw Open WebUI / provider model slugs into crisp, honest names. */
export function cleanModelTitle(rawName: string, rawId?: string | null): string {
  const s = (rawName || rawId || "").trim();
  if (!s) return "";
  // Normalize common IU REALLMS / open-weight naming quirks while keeping exact model identity.
  if (/^gpt[\s._-]*oss[\s._-]*(\d+b)/i.test(s)) {
    const m = /^gpt[\s._-]*oss[\s._-]*(\d+)b/i.exec(s)!;
    return `GPT-OSS ${m[1]}B`;
  }
  if (/^gemma[\s._-]*4[\s._-]*(\d+)b/i.test(s)) {
    const m = /^gemma[\s._-]*4[\s._-]*(\d+)b/i.exec(s)!;
    return `Gemma 4 ${m[1]}B`;
  }
  if (/^qwen[\s._-]*(\d+(?:\.\d+)?)[\s._-]*(\d+)b/i.test(s)) {
    const m = /^qwen[\s._-]*(\d+(?:\.\d+)?)[\s._-]*(\d+)b/i.exec(s)!;
    return `Qwen ${m[1]} ${m[2]}B`;
  }
  if (/^glm[\s._-]*(\d+(?:\.\d+)?)[\s._-]*flash/i.test(s)) {
    const m = /^glm[\s._-]*(\d+(?:\.\d+)?)/i.exec(s)!;
    return `GLM ${m[1]} Flash`;
  }
  return s;
}

/**
 * Semantic role, badge, and plain-English description for a model.
 * Keeps real names visible so developers aren't lost, while guiding students
 * who have no idea what "120B", "27b", "IT", or "Flash" means.
 */
export function modelSemantics(input: {
  id?: string | null;
  name: string;
  provider?: string;
  isDefault?: boolean;
  rankIndex?: number;
  sees?: "yes" | "no" | "unknown";
}): ModelSemantics {
  const title = cleanModelTitle(input.name, input.id);
  const hay = `${input.id ?? ""} ${input.name}`.toLowerCase();

  if (input.isDefault) {
    return {
      title,
      badge: "Default",
      summary: "Recommended pick for everyday chats",
      keywords: "default recommended auto best",
    };
  }

  // IU REALLMS models (ranked & described from actual architecture/benchmarks).
  // GLM 5.x Flash is a 320B MoE (18B active), 1M context, natively multimodal flagship, not a small speed tier.
  if (/glm[\s._-]*[5-9]/i.test(hay)) {
    return {
      title,
      badge: "Best",
      summary: "Best all-around · long readings, coding & reads slides",
      keywords: "best recommended flagship overall writing coding study essays vision slides multimodal 1m",
    };
  }
  if (/qwen[\s._-]*3(?:\.\d+)?/i.test(hay) && !/flash|mini|lite/i.test(hay)) {
    return {
      title,
      badge: "Reasoning",
      summary: "Strong at step-by-step math, coding & STEM diagrams",
      keywords: "math code coding reasoning proofs stem logic vision diagrams",
    };
  }
  if (/gemma[\s._-]*4/i.test(hay)) {
    return {
      title,
      badge: "Balanced",
      summary: input.sees === "yes" || input.provider === "reallms" ? "Clean everyday helper · reads screenshots & slides" : "Clean everyday helper",
      keywords: "balanced everyday study vision images slides screenshots",
    };
  }
  if (/gpt[\s._-]*oss/i.test(hay)) {
    return {
      title,
      badge: "Fast",
      summary: "Fast text-only model for quick writing & drafts",
      keywords: "fast quick text writing drafts openai",
    };
  }
  if (/glm[\s._-]*\d.*flash/i.test(hay)) {
    return {
      title,
      badge: "Fast",
      summary: "Fast replies for quick checks & flashcards",
      keywords: "fast quick speed flashcards summaries",
    };
  }

  // Claude family
  if (/\bopus\b/.test(hay)) {
    return {
      title,
      badge: "Best",
      summary: "Deepest reasoning, research & complex writing",
      keywords: "best pro deep reasoning writing complex",
    };
  }
  if (/\bsonnet\b/.test(hay)) {
    return {
      title,
      badge: "Balanced",
      summary: "Strong everyday balance of speed & quality",
      keywords: "balanced everyday recommended coding writing",
    };
  }
  if (/\bhaiku\b/.test(hay)) {
    return {
      title,
      badge: "Fast",
      summary: "Instant replies for quick questions",
      keywords: "fast quick cheap light",
    };
  }

  // OpenAI / ChatGPT family
  if (/\bcodex\b/.test(hay)) {
    return {
      title,
      badge: "Reasoning",
      summary: "Tuned for programming, debugging & technical work",
      keywords: "code coding programming debugging reasoning",
    };
  }
  if (/\bo[1-9]\b|\bo[1-9]-/.test(hay)) {
    return {
      title,
      badge: "Reasoning",
      summary: "Thinks step-by-step for hard math & logic",
      keywords: "reasoning math logic proofs stem thinking",
    };
  }
  if (/\bgpt-/.test(hay) && /\b(mini|nano)\b/.test(hay)) {
    return {
      title,
      badge: "Fast",
      summary: "Quick everyday answers & summaries",
      keywords: "fast quick mini everyday",
    };
  }
  if (/\bgpt-[5-9]/.test(hay)) {
    return {
      title,
      badge: "Best",
      summary: "Best all-around from OpenAI",
      keywords: "best flagship overall writing math code",
    };
  }
  if (/\bgpt-4o\b/.test(hay)) {
    return {
      title,
      badge: "Balanced",
      summary: "Fast, versatile everyday model",
      keywords: "balanced everyday",
    };
  }

  // Antigravity's orchestrators run a team of agents, not one model.
  if (/\borchestrator\b/.test(hay)) {
    return {
      title,
      badge: null,
      summary: "Splits big multi-step tasks across several agents",
      keywords: "agents orchestrator team multi-step projects",
    };
  }

  // Gemini family
  if (/\bgemini\b/.test(hay) && /flash-lite|lite/.test(hay)) {
    return {
      title,
      badge: "Fast",
      summary: "Ultra-fast for quick lookups",
      keywords: "fast quick lite",
    };
  }
  if (/\bgemini\b/.test(hay) && /\bflash\b/.test(hay)) {
    return {
      title,
      badge: "Fast",
      summary: "Fast & great with PDFs, images and notes",
      keywords: "fast vision pdf images",
    };
  }
  if (/\bgemini\b/.test(hay) && /\bpro\b/.test(hay)) {
    return {
      title,
      badge: "Best",
      summary: "Strongest for long readings, PDFs & hard problems",
      keywords: "best pro reasoning long pdf",
    };
  }

  // General open-weight / cloud heuristics
  if (/deepseek[\s._-]*r\d|\bqwq\b|thinking|reasoner/.test(hay)) {
    return {
      title,
      badge: "Reasoning",
      summary: "Thinks step-by-step on hard math & logic",
      keywords: "reasoning math logic thinking",
    };
  }
  if (/\b(flash|mini|nano|lite|small|tiny|instant|turbo)\b/.test(hay)) {
    return {
      title,
      badge: "Fast",
      summary: "Quick answers for light tasks",
      keywords: "fast quick speed",
    };
  }
  if (/\b(ultra|max|pro)\b|\b(120b|235b|405b|671b)\b/.test(hay) || (input.provider === "reallms" && input.rankIndex === 0)) {
    return {
      title,
      badge: "Best",
      summary: "Most capable for demanding tasks",
      keywords: "best flagship capable",
    };
  }

  return {
    title,
    badge: null,
    summary: input.sees === "yes" ? "General purpose · reads images" : null,
    keywords: input.sees === "yes" ? "vision images" : "",
  };
}
