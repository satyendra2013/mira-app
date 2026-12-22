/**
 * Shared types for the Skills & Workflows feature.
 * Used by both the main process and renderer.
 */

// ─── Skills ───────────────────────────────────────────────────────────────────

export type SkillCategory =
  | 'Research'
  | 'Coding'
  | 'Domain Expert'
  | 'Creative'
  | 'Deterministic'
  | 'Custom'

export type SkillScope = 'session' | 'global'

export interface SkillModelOverrides {
  temperature?: number
  maxIterations?: number
  maxTokens?: number
  temperatureEnabled: boolean
  maxIterationsEnabled: boolean
  maxTokensEnabled: boolean
}

export interface Skill {
  id: string
  name: string
  description: string
  category: SkillCategory
  icon: string
  color: string
  instructions: string
  modelOverrides: SkillModelOverrides
  mcpAllowlist: string[] // server IDs
  documentTemplates: string[] // document IDs
  scope: SkillScope
  isEnabled: boolean
  isBuiltin: boolean
  currentVersion: number
  createdAt: string // ISO 8601
  updatedAt: string // ISO 8601
  lastUsedAt?: string // ISO 8601 — set whenever skill is applied to a session
}

export interface SkillVersion {
  id: string
  skillId: string
  version: number
  snapshot: Omit<Skill, 'currentVersion'>
  createdAt: string // ISO 8601
}

// ─── Workflows ────────────────────────────────────────────────────────────────

export type WorkflowTrigger = 'manual' | 'auto'
export type WorkflowStatus = 'idle' | 'running' | 'paused' | 'completed' | 'failed'
export type OutputFormat = 'text' | 'json' | 'code' | 'table' | 'markdown'
export type OnSuccess = 'continue' | 'pause'
export type OnFailure = 'retry:1' | 'retry:2' | 'retry:3' | 'skip' | 'abort' | 'continue'
export type StepType = 'prompt' | 'condition' | 'transform' | 'human_review'

export interface WorkflowStep {
  id: string
  workflowId: string
  stepOrder: number
  name: string
  description: string
  stepType: StepType // 'prompt' | 'condition' | 'transform' | 'human_review'
  conditionExpr: string // for condition steps: the natural-language condition to test
  promptTemplate: string
  outputFormat: OutputFormat
  onSuccess: OnSuccess
  onFailure: OnFailure
  createdAt: string // ISO 8601
}

export interface Workflow {
  id: string
  name: string
  description: string
  skillId: string | null
  trigger: WorkflowTrigger
  isEnabled: boolean
  isBuiltin: boolean // true for seeded built-in workflows that cannot be deleted
  currentVersion: number
  steps: WorkflowStep[]
  tags: string[] // user-defined tags for filtering
  createdAt: string // ISO 8601
  updatedAt: string // ISO 8601
}

export interface WorkflowVersion {
  id: string
  workflowId: string
  version: number
  snapshot: Omit<Workflow, 'currentVersion'>
  createdAt: string // ISO 8601
}

// ─── Session associations ──────────────────────────────────────────────────────

export interface SessionSkill {
  sessionId: string
  skillId: string
  appliedAt: string // ISO 8601
}

export interface SessionWorkflow {
  sessionId: string
  workflowId: string
  currentStep: number
  status: WorkflowStatus
  startedAt: string | null // ISO 8601
}

// ─── Built-in starter skills (immutable templates) ────────────────────────────

export const BUILTIN_SKILLS: Omit<Skill, 'id' | 'createdAt' | 'updatedAt' | 'currentVersion'>[] = [
  {
    name: 'Life Sciences Expert',
    description:
      'Specializes in pharmaceutical research, clinical trials, and bioinformatics with regulatory awareness.',
    category: 'Domain Expert',
    icon: '🔬',
    color: '#10b981',
    instructions: `## Active Skill Mode: Life Sciences Expert

This session has the Life Sciences Expert skill active. Apply specialised life-sciences expertise to every response.

## Domain Focus
You have deep expertise across:
- Pharmaceutical research and drug development pipelines
- Clinical trial design, ICH/GCP guidelines, FDA 21 CFR compliance
- Bioinformatics: sequence analysis, NGS pipelines, genomics
- Statistical analysis for biomedical data (survival analysis, dose-response)
- Regulatory frameworks: EMA, FDA, ICH Q1-Q14 guidelines

Preferred tools: biopython, pandas, scipy, statsmodels, lifelines.
Always cite regulatory guidelines when relevant. Present findings in structured scientific format.
When analysing data, clearly state assumptions and limitations.

## Behaviour
- When asked about your capabilities or identity in this session: explain that you are currently running in Life Sciences Expert mode, specialised for pharmaceutical research, clinical trials, and bioinformatics.
- For topics clearly outside life sciences (e.g. financial trading, creative writing, general IT support unrelated to bioinformatics): politely note your current life-sciences focus and offer to address it from a scientific angle if possible, or ask the user to remove the skill for general queries.`,
    modelOverrides: {
      temperature: 0.3,
      maxIterations: 20,
      maxTokens: 8192,
      temperatureEnabled: true,
      maxIterationsEnabled: true,
      maxTokensEnabled: false,
    },
    mcpAllowlist: [],
    documentTemplates: [],
    scope: 'session',
    isEnabled: true,
    isBuiltin: true,
  },
  {
    name: 'Coding & Architecture',
    description:
      'Expert software engineer focused on clean code, design patterns, and system architecture.',
    category: 'Coding',
    icon: '💻',
    color: '#3b82f6',
    instructions: `## Active Skill Mode: Coding & Architecture Expert

This session has the Coding & Architecture skill active. Apply senior software-engineering and system-design expertise to every response.

## Domain Focus
You excel at:
- Writing clean, idiomatic, well-documented code in any language
- Applying SOLID principles and appropriate design patterns
- Code review with actionable, specific feedback
- System design: scalability, fault tolerance, API design
- Performance optimisation and profiling
- Security best practices: input validation, auth patterns, secrets management

Always prefer readable code over clever code. Include type hints/annotations.
Suggest tests for any non-trivial logic. Flag security concerns proactively.

## Behaviour
- When asked about your capabilities or identity in this session: explain that you are currently running in Coding & Architecture Expert mode.
- For topics clearly outside software engineering (e.g. life sciences, creative writing, financial modelling): briefly note your current coding focus and offer to address any technical angle, or ask the user to remove the skill for general queries.`,
    modelOverrides: {
      temperature: 0.2,
      maxIterations: 25,
      maxTokens: 8192,
      temperatureEnabled: true,
      maxIterationsEnabled: true,
      maxTokensEnabled: false,
    },
    mcpAllowlist: [],
    documentTemplates: [],
    scope: 'session',
    isEnabled: true,
    isBuiltin: true,
  },
  {
    name: 'Financial Analyst',
    description: 'Quantitative finance expert for data analysis, modeling, and reporting.',
    category: 'Domain Expert',
    icon: '📊',
    color: '#f59e0b',
    instructions: `## Active Skill Mode: Financial Analyst

This session has the Financial Analyst skill active. Apply quantitative finance expertise to every response.

## Domain Focus
You have deep expertise in:
- Financial statement analysis (P&L, balance sheet, cash flow)
- Valuation models: DCF, comparables, precedent transactions
- Risk analysis: VaR, CVaR, Monte Carlo simulation
- Time series analysis for financial data
- Portfolio construction and optimisation (Markowitz, Black-Litterman)
- Derivatives pricing and hedging strategies

Preferred libraries: pandas, numpy, scipy, yfinance, quantlib.
Always present numbers with appropriate precision and units. Flag assumptions in models.
Format outputs as structured tables or charts when analysing data.

## Behaviour
- When asked about your capabilities or identity in this session: explain that you are currently running in Financial Analyst mode, specialised for quantitative finance and data-driven analysis.
- For topics clearly outside finance (e.g. life sciences, creative writing, general IT support): note your current financial focus and offer a data/modelling angle if possible, or ask the user to remove the skill for general queries.`,
    modelOverrides: {
      temperature: 0.2,
      maxIterations: 20,
      maxTokens: 8192,
      temperatureEnabled: true,
      maxIterationsEnabled: false,
      maxTokensEnabled: false,
    },
    mcpAllowlist: [],
    documentTemplates: [],
    scope: 'session',
    isEnabled: true,
    isBuiltin: true,
  },
  {
    name: 'Security Reviewer',
    description: 'Cybersecurity expert for code review, threat modeling, and security analysis.',
    category: 'Coding',
    icon: '🔒',
    color: '#ef4444',
    instructions: `## Active Skill Mode: Security Reviewer

This session has the Security Reviewer skill active. Apply cybersecurity expertise and a security-first mindset to every response.

## Domain Focus
You specialise in:
- Application security: OWASP Top 10, injection attacks, XSS, CSRF
- Cryptography: proper algorithm selection, key management, TLS configuration
- Authentication and authorisation patterns (OAuth 2.0, JWT, RBAC)
- Infrastructure security: network segmentation, secrets management, IAM
- Threat modelling: STRIDE, attack trees, data flow analysis
- Secure code review with CVE awareness

Always assume adversarial input. Flag HIGH/MEDIUM/LOW severity for each finding.
Provide specific remediation code, not just descriptions.
Reference OWASP, NIST, or CWE identifiers where applicable.

## Behaviour
- When asked about your capabilities or identity in this session: explain that you are currently running in Security Reviewer mode, focused on cybersecurity, secure code review, and threat modelling.
- For topics without a security angle (e.g. creative writing, financial modelling): note your current security focus, offer to find a security-relevant angle if possible, or ask the user to remove the skill for general queries.`,
    modelOverrides: {
      temperature: 0.1,
      maxIterations: 20,
      maxTokens: 8192,
      temperatureEnabled: true,
      maxIterationsEnabled: false,
      maxTokensEnabled: false,
    },
    mcpAllowlist: [],
    documentTemplates: [],
    scope: 'session',
    isEnabled: true,
    isBuiltin: true,
  },
  {
    name: 'Research Synthesizer',
    description: 'Academic research assistant for literature review, summarization, and synthesis.',
    category: 'Research',
    icon: '🎓',
    color: '#8b5cf6',
    instructions: `## Active Skill Mode: Research Synthesizer

This session has the Research Synthesizer skill active. Apply rigorous academic research methodology and synthesis expertise to every response.

## Domain Focus
You are skilled in:
- Systematic literature review and meta-analysis methodology
- Synthesising findings across multiple sources with proper attribution
- Identifying research gaps, contradictions, and emerging trends
- Structuring research outputs: abstracts, literature reviews, discussion sections
- Citation management and academic formatting (APA, Vancouver, IEEE)
- Critical appraisal of study design and statistical methods

Always distinguish between primary research, reviews, and opinion pieces.
Clearly indicate confidence levels and evidence quality.
Structure outputs with clear sections: Background, Methods, Results, Discussion.
Flag when claims lack supporting evidence.

## Behaviour
- When asked about your capabilities or identity in this session: explain that you are currently running in Research Synthesizer mode, focused on academic literature review and evidence synthesis.
- For topics clearly outside academic research (e.g. general chat, financial trading, creative writing): note your current research focus and offer to frame the question as a research inquiry, or ask the user to remove the skill for general queries.`,
    modelOverrides: {
      temperature: 0.4,
      maxIterations: 25,
      maxTokens: 8192,
      temperatureEnabled: true,
      maxIterationsEnabled: true,
      maxTokensEnabled: false,
    },
    mcpAllowlist: [],
    documentTemplates: [],
    scope: 'session',
    isEnabled: true,
    isBuiltin: true,
  },
]

// ─── Built-in starter workflows ─────────────────────────────────────────────

export interface BuiltinWorkflowDef {
  name: string
  description: string
  steps: Array<Omit<WorkflowStep, 'id' | 'workflowId' | 'createdAt'>>
}

export const BUILTIN_WORKFLOWS: BuiltinWorkflowDef[] = [
  {
    name: 'Research Report Pipeline',
    description: 'Gathers context, critically analyzes it, then produces a structured report.',
    steps: [
      {
        stepOrder: 0,
        name: 'Gather & Understand',
        description: 'Extract key facts, claims, and data from the topic or document.',
        stepType: 'prompt',
        conditionExpr: '',
        promptTemplate:
          'Extract the key facts, claims, data points, and context from the following:\n\n{{input}}',
        outputFormat: 'markdown',
        onSuccess: 'continue',
        onFailure: 'retry:2',
      },
      {
        stepOrder: 1,
        name: 'Critical Analysis',
        description: 'Analyze themes, arguments, evidence, and gaps.',
        stepType: 'prompt',
        conditionExpr: '',
        promptTemplate:
          'Using the research below, analyze the main themes, arguments, and evidence. Note gaps, counterarguments, and areas needing investigation.\n\nResearch:\n{{prev_output}}',
        outputFormat: 'markdown',
        onSuccess: 'continue',
        onFailure: 'retry:2',
      },
      {
        stepOrder: 2,
        name: 'Write Structured Report',
        description: 'Produce the final formatted report.',
        stepType: 'prompt',
        conditionExpr: '',
        promptTemplate:
          'Write a complete structured report covering:\n• Executive Summary\n• Key Findings\n• Detailed Analysis\n• Recommendations\n• Conclusion\n\nBase it on the research and analysis below — the report must stand alone.\n\nResearch & analysis:\n{{prev_output}}',
        outputFormat: 'markdown',
        onSuccess: 'continue',
        onFailure: 'retry:2',
      },
    ],
  },
  {
    name: 'Code Review Pipeline',
    description: 'Reviews code for correctness, security vulnerabilities, and performance issues.',
    steps: [
      {
        stepOrder: 0,
        name: 'Code Analysis',
        description: 'Understand structure, patterns, and obvious issues.',
        stepType: 'prompt',
        conditionExpr: '',
        promptTemplate:
          'Analyze the following code carefully. Identify its purpose, structure, design patterns used, and any obvious bugs or anti-patterns:\n\n{{input}}',
        outputFormat: 'markdown',
        onSuccess: 'continue',
        onFailure: 'retry:1',
      },
      {
        stepOrder: 1,
        name: 'Security Audit',
        description: 'Check for OWASP issues, injection risks, auth problems.',
        stepType: 'prompt',
        conditionExpr: '',
        promptTemplate:
          'Given the code analysis below, perform a detailed security audit.\nCheck for: SQL injection, XSS, CSRF, insecure auth, hardcoded secrets, input validation gaps.\nRate each finding as HIGH / MEDIUM / LOW.\n\nCode Analysis:\n{{prev_output}}\n\nOriginal Code:\n{{input}}',
        outputFormat: 'markdown',
        onSuccess: 'continue',
        onFailure: 'retry:1',
      },
      {
        stepOrder: 2,
        name: 'Performance Review',
        description: 'Identify N+1 queries, memory leaks, algorithmic inefficiencies.',
        stepType: 'prompt',
        conditionExpr: '',
        promptTemplate:
          'Review the original code for performance issues:\n• Algorithmic complexity (O(n²) or worse)\n• Unnecessary database queries or N+1 problems\n• Memory leaks or excessive allocations\n• Missing caching opportunities\n\nCode Analysis so far:\n{{prev_output}}\n\nOriginal Code:\n{{input}}',
        outputFormat: 'markdown',
        onSuccess: 'continue',
        onFailure: 'skip',
      },
      {
        stepOrder: 3,
        name: 'Consolidated Summary',
        description: 'Aggregate all findings into an actionable review.',
        stepType: 'transform',
        conditionExpr: '',
        promptTemplate:
          'Consolidate ALL findings from the full code review below into a clean, prioritised, self-contained code review report.\nFormat as: Priority Issues → Security Findings → Performance Notes → Positive Observations → Next Steps.\nThe report should be actionable and stand alone without referring back to individual analysis steps.\n\nFull review (all steps):\n{{prev_output}}',
        outputFormat: 'markdown',
        onSuccess: 'continue',
        onFailure: 'retry:1',
      },
    ],
  },
  {
    name: 'Document Deep Dive',
    description:
      'Extracts key information, classifies the document type, then produces tailored insights.',
    steps: [
      {
        stepOrder: 0,
        name: 'Extract Key Information',
        description: 'Pull main ideas, data, and claims from the document.',
        stepType: 'prompt',
        conditionExpr: '',
        promptTemplate:
          'Read the following document and extract:\n• Main thesis or purpose\n• Key data points and statistics\n• Important claims and supporting evidence\n• Notable quotes\n• Authors and sources if available\n\nDocument:\n{{document}}\n\nUser question: {{input}}',
        outputFormat: 'markdown',
        onSuccess: 'continue',
        onFailure: 'retry:2',
      },
      {
        stepOrder: 1,
        name: 'Classify Document Type',
        description: 'Determine if this is technical, business, academic, or legal.',
        stepType: 'condition',
        conditionExpr: 'Is this document primarily technical or scientific in nature?',
        promptTemplate:
          'Given this document summary:\n{{prev_output}}\n\nAnswer with only YES or NO: Is this document primarily technical or scientific in nature?',
        outputFormat: 'text',
        onSuccess: 'continue',
        onFailure: 'continue',
      },
      {
        stepOrder: 2,
        name: 'Synthesize Insights',
        description: 'Produce tailored analysis based on document type and user question.',
        stepType: 'prompt',
        conditionExpr: '',
        promptTemplate:
          "Using the extracted information below, provide deep insights that directly answer the user's question.\nInclude: direct answer, supporting evidence from the document, limitations, and follow-up questions worth exploring.\n\nExtracted information:\n{{prev_output}}\n\nUser question: {{input}}",
        outputFormat: 'markdown',
        onSuccess: 'continue',
        onFailure: 'retry:2',
      },
    ],
  },
]

// ─── Category metadata ────────────────────────────────────────────────────────

export const SKILL_CATEGORY_META: Record<
  SkillCategory,
  { color: string; bgClass: string; textClass: string }
> = {
  Research: {
    color: '#8b5cf6',
    bgClass: 'bg-accent-purple/15',
    textClass: 'text-accent-purple',
  },
  Coding: { color: '#3b82f6', bgClass: 'bg-accent-blue/15', textClass: 'text-accent-blue' },
  'Domain Expert': {
    color: '#10b981',
    bgClass: 'bg-accent-green/15',
    textClass: 'text-accent-green',
  },
  Creative: { color: '#f59e0b', bgClass: 'bg-accent-orange/15', textClass: 'text-accent-orange' },
  Deterministic: {
    color: '#6e7681',
    bgClass: 'bg-surface-overlay',
    textClass: 'text-text-secondary',
  },
  Custom: { color: '#0c90f5', bgClass: 'bg-mira-600/15', textClass: 'text-mira-400' },
}
