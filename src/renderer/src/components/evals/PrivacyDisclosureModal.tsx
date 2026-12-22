/**
 * PrivacyDisclosureModal — REQ-10
 *
 * Shown once before the first LLM judge eval is created/activated.
 * Explains that response content will be sent to AWS Bedrock for evaluation.
 * "Accept" saves the disclosed flag and proceeds. "Cancel" aborts.
 */

import { Shield, ExternalLink, Lock, AlertTriangle } from 'lucide-react'

interface PrivacyDisclosureModalProps {
  onAccept: () => void
  onCancel: () => void
}

export function PrivacyDisclosureModal({
  onAccept,
  onCancel,
}: Readonly<PrivacyDisclosureModalProps>) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div className="relative w-[520px] max-h-[90vh] rounded-2xl bg-surface-raised border border-border-default shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center gap-3 px-6 py-4 border-b border-border-subtle bg-surface-base shrink-0">
          <div className="w-8 h-8 rounded-lg bg-accent-orange/15 flex items-center justify-center shrink-0">
            <Shield size={16} className="text-accent-orange" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-text-primary leading-none">
              LLM Judge Privacy Notice
            </h2>
            <p className="text-2xs text-text-muted mt-0.5">
              One-time disclosure — required before activation
            </p>
          </div>
        </div>

        {/* Body */}
        <div className="overflow-y-auto custom-scrollbar flex-1 px-6 py-5 space-y-4">
          <div className="flex items-start gap-3 p-3 rounded-lg bg-accent-orange/8 border border-accent-orange/20">
            <AlertTriangle size={14} className="text-accent-orange mt-0.5 shrink-0" />
            <p className="text-xs text-text-secondary leading-relaxed">
              LLM judge evals send your agent&apos;s input and output to{' '}
              <strong className="text-text-primary">AWS Bedrock</strong> for scoring. This data
              leaves your device.
            </p>
          </div>

          <div className="space-y-3">
            <h3 className="text-xs font-semibold text-text-primary uppercase tracking-wider">
              What is sent to AWS Bedrock
            </h3>
            <ul className="space-y-2">
              {[
                "The agent's input message (your question)",
                "The agent's output response (the answer being evaluated)",
                'Conversation history (last 2 turns) when available',
              ].map((item) => (
                <li key={item} className="flex items-start gap-2 text-xs text-text-secondary">
                  <span className="w-1 h-1 rounded-full bg-accent-green mt-1.5 shrink-0" />
                  {item}
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-3">
            <h3 className="text-xs font-semibold text-text-primary uppercase tracking-wider">
              What is never sent
            </h3>
            <ul className="space-y-2">
              {[
                'Your AWS credentials or API keys',
                'MIRA settings or configuration',
                'Crash reports or error logs',
                'Any data when Local-Only Mode is enabled in Settings',
              ].map((item) => (
                <li key={item} className="flex items-start gap-2 text-xs text-text-secondary">
                  <Lock size={10} className="text-accent-green mt-0.5 shrink-0" />
                  {item}
                </li>
              ))}
            </ul>
          </div>

          <div className="p-3 rounded-lg bg-surface-overlay border border-border-subtle text-xs text-text-muted space-y-1.5">
            <p>
              <strong className="text-text-secondary">Your existing AWS credentials</strong> for
              MIRA are used — no additional API key is required.
            </p>
            <p>
              You can disable LLM judge evals at any time via{' '}
              <strong className="text-text-secondary">Settings → Evals → Local-Only Mode</strong>.
            </p>
            <a
              href="https://aws.amazon.com/privacy/"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-accent-blue  hover:text-accent-blue  transition-colors"
            >
              AWS Privacy Policy <ExternalLink size={10} />
            </a>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-border-subtle bg-surface-base shrink-0">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-1.5 rounded text-sm text-text-secondary hover:text-text-primary transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onAccept}
            className="px-4 py-1.5 bg-accent-blue text-white rounded text-sm font-medium hover:bg-accent-hover transition-colors"
          >
            Accept &amp; Continue
          </button>
        </div>
      </div>
    </div>
  )
}
